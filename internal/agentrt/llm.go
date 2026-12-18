package agentrt

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

type llmMessage struct {
	Role       string        `json:"role"`
	Content    any           `json:"content,omitempty"`
	ToolCallID string        `json:"tool_call_id,omitempty"`
	Name       string        `json:"name,omitempty"`
	ToolCalls  []llmToolCall `json:"tool_calls,omitempty"`
}

type llmToolCall struct {
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Function llmFunctionCall `json:"function"`
}

type llmFunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type llmToolSpec struct {
	Type     string          `json:"type"`
	Function llmFunctionSpec `json:"function"`
}

type llmFunctionSpec struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

type llmCompletionRequest struct {
	Provider    string
	BaseURL     string
	Model       string
	APIKey      string
	Temperature float64
	Messages    []llmMessage
	Tools       []llmToolSpec
	Stream      bool
	OnTextDelta func(delta string)
}

type llmCompletionResponse struct {
	Content          string
	ToolCalls        []llmToolCall
	PromptTokens     int
	CompletionTokens int
	FinishReason     string
}

type llmClient struct {
	http *http.Client
}

func newLLMClient() *llmClient {
	return &llmClient{
		http: &http.Client{
			Timeout: 120 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (c *llmClient) Complete(ctx context.Context, req llmCompletionRequest) (llmCompletionResponse, error) {
	if strings.EqualFold(strings.TrimSpace(req.Provider), "gemini") {
		return c.completeGemini(ctx, req)
	}
	return c.completeOpenAICompatible(ctx, req)
}

func (c *llmClient) completeOpenAICompatible(ctx context.Context, req llmCompletionRequest) (llmCompletionResponse, error) {
	base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	endpoint := base
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint += "/chat/completions"
	}

	payload := map[string]any{
		"model":       req.Model,
		"messages":    req.Messages,
		"temperature": req.Temperature,
		"stream":      req.Stream,
	}
	if len(req.Tools) > 0 {
		payload["tools"] = req.Tools
		payload["tool_choice"] = "auto"
	}

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return llmCompletionResponse{}, ctx.Err()
			case <-time.After(time.Duration(attempt) * 800 * time.Millisecond):
			}
		}
		res, retryable, err := c.doOpenAIRequest(ctx, endpoint, req.APIKey, payload, req.Stream, req.OnTextDelta)
		if err == nil {
			return res, nil
		}
		lastErr = err
		if !retryable || ctx.Err() != nil {
			return llmCompletionResponse{}, err
		}
	}
	return llmCompletionResponse{}, lastErr
}

func (c *llmClient) doOpenAIRequest(
	ctx context.Context,
	endpoint, apiKey string,
	payload map[string]any,
	wantStream bool,
	onDelta func(string),
) (llmCompletionResponse, bool, error) {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return llmCompletionResponse{}, false, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return llmCompletionResponse{}, false, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if wantStream {
		httpReq.Header.Set("Accept", "text/event-stream, application/json")
	} else {
		httpReq.Header.Set("Accept", "application/json")
	}
	if strings.TrimSpace(apiKey) != "" {
		httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	}

	resp, err := c.http.Do(httpReq)
	if err != nil {
		if ctx.Err() != nil {
			return llmCompletionResponse{}, false, ctx.Err()
		}
		return llmCompletionResponse{}, true, fmt.Errorf("模型请求失败: %s", SanitizeSecretError(err, apiKey))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		errMsg := extractProviderErrorMessage(rawErr)
		if errMsg == "" {
			errMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		retryable := resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500
		return llmCompletionResponse{}, retryable, fmt.Errorf("模型接口返回 HTTP %d: %s", resp.StatusCode, SanitizeSecretError(errors.New(errMsg), apiKey))
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if wantStream && strings.Contains(ct, "text/event-stream") {
		res, err := parseOpenAISSE(resp.Body, onDelta)
		return res, false, err
	}
	res, err := parseOpenAIJSON(resp.Body)
	if err == nil && onDelta != nil && res.Content != "" {
		onDelta(res.Content)
	}
	return res, false, err
}

func extractProviderErrorMessage(raw []byte) string {
	var parsed struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &parsed) == nil && parsed.Error != nil {
		switch v := parsed.Error.(type) {
		case string:
			return strings.TrimSpace(v)
		case map[string]any:
			if msg, ok := v["message"].(string); ok && strings.TrimSpace(msg) != "" {
				return strings.TrimSpace(msg)
			}
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 240 {
		s = s[:240] + "…"
	}
	return s
}

func parseOpenAIJSON(r io.Reader) (llmCompletionResponse, error) {
	var body struct {
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content   string        `json:"content"`
				ToolCalls []llmToolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := json.NewDecoder(io.LimitReader(r, 8<<20)).Decode(&body); err != nil {
		return llmCompletionResponse{}, fmt.Errorf("解析模型响应失败: %w", err)
	}
	if len(body.Choices) == 0 {
		return llmCompletionResponse{}, errors.New("模型未返回有效回复 choices")
	}
	c := body.Choices[0]
	return llmCompletionResponse{
		Content:          c.Message.Content,
		ToolCalls:        c.Message.ToolCalls,
		PromptTokens:     body.Usage.PromptTokens,
		CompletionTokens: body.Usage.CompletionTokens,
		FinishReason:     c.FinishReason,
	}, nil
}

func parseOpenAISSE(r io.Reader, onDelta func(string)) (llmCompletionResponse, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)

	var contentBuf strings.Builder
	type partialTC struct {
		id   string
		typ  string
		name string
		args strings.Builder
	}
	tcMap := map[int]*partialTC{}
	var out llmCompletionResponse

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var chunk struct {
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content   string `json:"content"`
					ToolCalls []struct {
						Index    int    `json:"index"`
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		if chunk.Usage != nil {
			out.PromptTokens = chunk.Usage.PromptTokens
			out.CompletionTokens = chunk.Usage.CompletionTokens
		}
		for _, ch := range chunk.Choices {
			if ch.FinishReason != "" {
				out.FinishReason = ch.FinishReason
			}
			if ch.Delta.Content != "" {
				contentBuf.WriteString(ch.Delta.Content)
				if onDelta != nil {
					onDelta(ch.Delta.Content)
				}
			}
			for _, tc := range ch.Delta.ToolCalls {
				cur, ok := tcMap[tc.Index]
				if !ok {
					cur = &partialTC{typ: "function"}
					tcMap[tc.Index] = cur
				}
				if tc.ID != "" {
					cur.id = tc.ID
				}
				if tc.Type != "" {
					cur.typ = tc.Type
				}
				if tc.Function.Name != "" {
					cur.name += tc.Function.Name
				}
				if tc.Function.Arguments != "" {
					cur.args.WriteString(tc.Function.Arguments)
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return llmCompletionResponse{}, fmt.Errorf("读取流式响应中断: %w", err)
	}

	out.Content = contentBuf.String()
	if len(tcMap) > 0 {
		indices := make([]int, 0, len(tcMap))
		for idx := range tcMap {
			indices = append(indices, idx)
		}
		sort.Ints(indices)
		for _, idx := range indices {
			cur := tcMap[idx]
			id := cur.id
			if id == "" {
				id = fmt.Sprintf("call_%d", idx)
			}
			args := strings.TrimSpace(cur.args.String())
			if args == "" {
				args = "{}"
			}
			out.ToolCalls = append(out.ToolCalls, llmToolCall{
				ID:   id,
				Type: cur.typ,
				Function: llmFunctionCall{
					Name:      cur.name,
					Arguments: args,
				},
			})
		}
	}
	return out, nil
}

// completeGemini adapts messages + function declarations to Gemini generateContent
// so users with Gemini endpoints can also run the full tool-calling agent loop.
func (c *llmClient) completeGemini(ctx context.Context, req llmCompletionRequest) (llmCompletionResponse, error) {
	base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	modelName := strings.TrimPrefix(strings.TrimSpace(req.Model), "models/")
	endpoint := fmt.Sprintf("%s/v1beta/models/%s:generateContent", base, modelName)

	var systemParts []map[string]any
	var contents []map[string]any
	toolIDToName := map[string]string{}

	for _, m := range req.Messages {
		switch m.Role {
		case "system":
			if s, ok := m.Content.(string); ok && strings.TrimSpace(s) != "" {
				systemParts = append(systemParts, map[string]any{"text": s})
			}
		case "user":
			if s, ok := m.Content.(string); ok {
				contents = append(contents, map[string]any{
					"role":  "user",
					"parts": []map[string]any{{"text": s}},
				})
			}
		case "assistant":
			var parts []map[string]any
			if s, ok := m.Content.(string); ok && strings.TrimSpace(s) != "" {
				parts = append(parts, map[string]any{"text": s})
			}
			for _, tc := range m.ToolCalls {
				toolIDToName[tc.ID] = tc.Function.Name
				var args map[string]any
				_ = json.Unmarshal([]byte(tc.Function.Arguments), &args)
				if args == nil {
					args = map[string]any{}
				}
				parts = append(parts, map[string]any{
					"functionCall": map[string]any{
						"name": tc.Function.Name,
						"args": args,
					},
				})
			}
			if len(parts) > 0 {
				contents = append(contents, map[string]any{"role": "model", "parts": parts})
			}
		case "tool":
			fnName := m.Name
			if fnName == "" {
				fnName = toolIDToName[m.ToolCallID]
			}
			var respObj any
			if s, ok := m.Content.(string); ok {
				if err := json.Unmarshal([]byte(s), &respObj); err != nil {
					respObj = map[string]any{"result": s}
				}
			}
			respMap, ok := respObj.(map[string]any)
			if !ok {
				respMap = map[string]any{"result": respObj}
			}
			contents = append(contents, map[string]any{
				"role": "user",
				"parts": []map[string]any{{
					"functionResponse": map[string]any{
						"name":     fnName,
						"response": respMap,
					},
				}},
			})
		}
	}

	body := map[string]any{
		"contents": contents,
		"generationConfig": map[string]any{
			"temperature": req.Temperature,
		},
	}
	if len(systemParts) > 0 {
		body["systemInstruction"] = map[string]any{"parts": systemParts}
	}
	if len(req.Tools) > 0 {
		decls := make([]map[string]any, 0, len(req.Tools))
		for _, t := range req.Tools {
			decls = append(decls, map[string]any{
				"name":        t.Function.Name,
				"description": t.Function.Description,
				"parameters":  t.Function.Parameters,
			})
		}
		body["tools"] = []map[string]any{{"functionDeclarations": decls}}
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return llmCompletionResponse{}, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawBody))
	if err != nil {
		return llmCompletionResponse{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(req.APIKey) != "" {
		httpReq.Header.Set("x-goog-api-key", strings.TrimSpace(req.APIKey))
	}

	resp, err := c.http.Do(httpReq)
	if err != nil {
		return llmCompletionResponse{}, fmt.Errorf("Gemini 请求失败: %s", SanitizeSecretError(err, req.APIKey))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return llmCompletionResponse{}, fmt.Errorf("Gemini 接口返回 HTTP %d: %s", resp.StatusCode, SanitizeSecretError(errors.New(extractProviderErrorMessage(rawErr)), req.APIKey))
	}

	var parsed struct {
		Candidates []struct {
			FinishReason string `json:"finishReason"`
			Content      struct {
				Parts []struct {
					Thought      bool   `json:"thought"`
					Text         string `json:"text"`
					FunctionCall *struct {
						Name string         `json:"name"`
						Args map[string]any `json:"args"`
					} `json:"functionCall"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
		UsageMetadata struct {
			PromptTokenCount     int `json:"promptTokenCount"`
			CandidatesTokenCount int `json:"candidatesTokenCount"`
		} `json:"usageMetadata"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&parsed); err != nil {
		return llmCompletionResponse{}, fmt.Errorf("解析 Gemini 响应失败: %w", err)
	}
	if len(parsed.Candidates) == 0 {
		return llmCompletionResponse{}, errors.New("Gemini 未返回候选回复")
	}

	out := llmCompletionResponse{
		PromptTokens:     parsed.UsageMetadata.PromptTokenCount,
		CompletionTokens: parsed.UsageMetadata.CandidatesTokenCount,
		FinishReason:     parsed.Candidates[0].FinishReason,
	}
	var textBuf strings.Builder
	for i, p := range parsed.Candidates[0].Content.Parts {
		if p.Text != "" && !p.Thought {
			textBuf.WriteString(p.Text)
		}
		if p.FunctionCall != nil {
			argBytes, _ := json.Marshal(p.FunctionCall.Args)
			if len(argBytes) == 0 || string(argBytes) == "null" {
				argBytes = []byte("{}")
			}
			out.ToolCalls = append(out.ToolCalls, llmToolCall{
				ID:   fmt.Sprintf("gem_call_%d", i),
				Type: "function",
				Function: llmFunctionCall{
					Name:      p.FunctionCall.Name,
					Arguments: string(argBytes),
				},
			})
		}
	}
	out.Content = textBuf.String()
	if req.OnTextDelta != nil && out.Content != "" {
		req.OnTextDelta(out.Content)
	}
	return out, nil
}

// ListModels fetches available model identifiers from an OpenAI-compatible or Gemini endpoint.
func (c *llmClient) ListModels(ctx context.Context, provider, baseURL, apiKey string) ([]string, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	isGemini := strings.EqualFold(strings.TrimSpace(provider), "gemini")
	endpoint := base + "/models"
	if isGemini {
		endpoint = base + "/v1beta/models"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if strings.TrimSpace(apiKey) != "" {
		if isGemini {
			req.Header.Set("x-goog-api-key", strings.TrimSpace(apiKey))
		} else {
			req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
		}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("获取模型列表失败: %s", SanitizeSecretError(err, apiKey))
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("模型列表接口返回 HTTP %d: %s", resp.StatusCode, SanitizeSecretError(errors.New(extractProviderErrorMessage(rawErr)), apiKey))
	}
	var parsed struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&parsed); err != nil {
		return nil, fmt.Errorf("解析模型列表失败: %w", err)
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(parsed.Data)+len(parsed.Models))
	for _, d := range parsed.Data {
		id := strings.TrimSpace(d.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, m := range parsed.Models {
		id := strings.TrimPrefix(strings.TrimSpace(m.Name), "models/")
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	if len(out) > 40 {
		out = out[:40]
	}
	return out, nil
}
