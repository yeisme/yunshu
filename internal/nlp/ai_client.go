package nlp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"yunshu/internal/model"
)

type AISettings struct{ Provider, BaseURL, Model, APIKey string }

func ValidateEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())
}
func ParseAI(ctx context.Context, cfg AISettings, text string, today time.Time, local *Result) (*Result, error) {
	if !ValidateEndpoint(cfg.BaseURL) {
		return nil, errors.New("invalid AI endpoint")
	}
	payload := map[string]any{"text": text, "today": today.In(model.Shanghai).Format(time.DateOnly), "local_parse": local}
	input, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	endpoint := strings.TrimRight(cfg.BaseURL, "/")
	prompt := "Extract only the described transaction. Respond with a JSON object containing direction (income,expense,refund), amount_minor (positive integer), currency, business_date (YYYY-MM-DD), merchant_name and optional people_count. Return null if ambiguous."
	messages := []map[string]string{{"role": "system", "content": prompt}, {"role": "user", "content": string(input)}}
	body := map[string]any{"model": cfg.Model, "messages": messages, "stream": false}
	switch cfg.Provider {
	case "ollama":
		endpoint += "/api/chat"
		body["format"] = "json"
	case "openai_compatible":
		endpoint += "/chat/completions"
		body["response_format"] = map[string]string{"type": "json_object"}
	default:
		return nil, errors.New("unsupported AI provider")
	}
	data, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("AI HTTP %d", resp.StatusCode)
	}
	type message struct{ Content string }
	var reply struct {
		Message message
		Choices []struct{ Message message }
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&reply); err != nil {
		return nil, err
	}
	content := reply.Message.Content
	if cfg.Provider == "openai_compatible" && len(reply.Choices) > 0 {
		content = reply.Choices[0].Message.Content
	}
	var d struct {
		Direction    string
		AmountMinor  int64 `json:"amount_minor"`
		Currency     string
		BusinessDate string  `json:"business_date"`
		MerchantName *string `json:"merchant_name"`
		PeopleCount  int     `json:"people_count"`
	}
	if err = json.Unmarshal([]byte(content), &d); err != nil {
		return nil, err
	}
	if _, err = time.Parse(time.DateOnly, d.BusinessDate); err != nil {
		return nil, err
	}
	_, valid := model.CurrencyExponent(d.Currency)
	if !valid || d.AmountMinor <= 0 || (d.Direction != "income" && d.Direction != "refund" && d.Direction != "expense") || d.PeopleCount < 0 || d.PeopleCount > 10000 {
		return nil, errors.New("invalid AI parse")
	}
	r := Result{}
	if local != nil {
		r = *local
		if *local.AmountMinor != d.AmountMinor || local.Currency != d.Currency {
			return nil, errors.New("AI amount differs from stated amount")
		}
	}
	r.Engine = "ai"
	r.Direction = d.Direction
	r.Currency = d.Currency
	r.AmountMinor = &d.AmountMinor
	r.BusinessDate = d.BusinessDate
	r.MerchantName = d.MerchantName
	r.Confidence = 0.8
	if d.PeopleCount >= 2 {
		r.AASplit = split(d.AmountMinor, d.PeopleCount)
	}
	return &r, nil
}
