package syncclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// doAuthedJSON executes an authenticated request and automatically retries once via
// Keychain refresh rotation on HTTP 401.
func (c *Client) doAuthedJSON(ctx context.Context, method, path string, reqBody, respOut any) error {
	tok, err := c.ensureAccessTokenLocked(ctx)
	if err != nil {
		return err
	}
	err = c.doJSON(ctx, method, path, tok, reqBody, respOut)
	if err == nil {
		return nil
	}
	var apiErr *ServerAPIError
	if errors.As(err, &apiErr) && apiErr.HTTPStatus == http.StatusUnauthorized {
		if rErr := c.refreshSessionLocked(ctx); rErr == nil {
			tok2, _ := c.custody.AccessToken(c.now())
			if tok2 != "" {
				return c.doJSON(ctx, method, path, tok2, reqBody, respOut)
			}
		}
	}
	return err
}

func (c *Client) doJSON(ctx context.Context, method, path, bearer string, reqBody, respOut any) error {
	if c.serverURL == "" {
		return errors.New("syncclient: server URL is not configured")
	}
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("marshal request: %w", err)
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.serverURL+path, bodyReader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}

	resp, err := c.currentHTTPClient().Do(req)
	if err != nil {
		return fmt.Errorf("sync http %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("read sync response: %w", err)
	}

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if respOut != nil && len(bytes.TrimSpace(respBytes)) > 0 {
			if err := json.Unmarshal(respBytes, respOut); err != nil {
				return fmt.Errorf("decode response %s %s: %w", method, path, err)
			}
		}
		return nil
	}

	var errEnv serverErrorEnvelope
	_ = json.Unmarshal(respBytes, &errEnv)
	if resp.StatusCode == http.StatusConflict && errEnv.Error.Code == "YUNSHU_REVISION_CONFLICT" {
		var srvRev int64
		if errEnv.ServerRevision != nil {
			srvRev = *errEnv.ServerRevision
		}
		return &RevisionConflictError{
			Code:           errEnv.Error.Code,
			Message:        errEnv.Error.Message,
			ServerSeq:      errEnv.ServerSeq,
			ServerRevision: srvRev,
			Conflicts:      errEnv.Conflicts,
		}
	}
	code := errEnv.Error.Code
	if code == "" {
		code = fmt.Sprintf("HTTP_%d", resp.StatusCode)
	}
	msg := errEnv.Error.Message
	if msg == "" {
		msg = strings.TrimSpace(string(respBytes))
	}
	return &ServerAPIError{
		HTTPStatus: resp.StatusCode,
		Code:       code,
		Message:    msg,
		Retryable:  errEnv.Error.Retryable || resp.StatusCode >= 500,
	}
}
