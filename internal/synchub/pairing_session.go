package synchub

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	pairingTTL     = 5 * time.Minute
	maxActiveCodes = 10
)

type PairingCodeSession struct {
	Code        string `json:"code"`
	Formatted   string `json:"formatted"`
	HubURL      string `json:"hub_url"`
	Fingerprint string `json:"fingerprint"`
	CreatedAt   string `json:"created_at"`
	ExpiresAt   string `json:"expires_at"`
	Used        bool   `json:"used"`
}

type PendingPairingRequest struct {
	RequestID   string `json:"request_id"`
	Code        string `json:"code"`
	DeviceName  string `json:"device_name"`
	ClientIP    string `json:"client_ip"`
	Fingerprint string `json:"fingerprint"`
	State       string `json:"state"`
	CreatedAt   string `json:"created_at"`
	ExpiresAt   string `json:"expires_at"`
}

type issuedCode struct {
	PairingCodeSession
	deadline time.Time
}

// PairingController keeps codes and the host approval queue in memory. Both
// submission and approval must happen within five minutes of code issuance.
type PairingController struct {
	mu      sync.Mutex
	nowFn   func() time.Time
	codes   map[string]*issuedCode
	pending []PendingPairingRequest // in submission order
}

func NewPairingController(nowFn func() time.Time) *PairingController {
	if nowFn == nil {
		panic("synchub: NewPairingController requires a non-nil clock")
	}
	return &PairingController{nowFn: nowFn, codes: make(map[string]*issuedCode)}
}

// pruneLocked removes expired codes and their pending requests, and counts
// codes still available to submit. Spent codes stay reserved until expiry.
func (c *PairingController) pruneLocked(now time.Time) (available int) {
	for key, code := range c.codes {
		if !now.Before(code.deadline) {
			delete(c.codes, key)
		} else if !code.Used {
			available++
		}
	}
	c.pending = slices.DeleteFunc(c.pending, func(request PendingPairingRequest) bool {
		return c.codes[request.Code] == nil
	})
	return available
}

func (c *PairingController) CreateCode(hubURL, fingerprint string) (PairingCodeSession, error) {
	if err := (PairingPayload{Version: 1, HubURL: hubURL}).validate(); err != nil {
		return PairingCodeSession{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.nowFn()
	if c.pruneLocked(now) >= maxActiveCodes {
		return PairingCodeSession{}, errors.New("already at the limit of ten active pairing codes")
	}
	codeSpace := big.NewInt(1_000_000)
	for range 32 {
		n, err := rand.Int(rand.Reader, codeSpace)
		if err != nil {
			return PairingCodeSession{}, err
		}
		code := fmt.Sprintf("%06d", n.Int64())
		if c.codes[code] != nil {
			continue
		}
		deadline := now.Add(pairingTTL)
		session := PairingCodeSession{
			Code: code, Formatted: code[:3] + "-" + code[3:], HubURL: hubURL, Fingerprint: fingerprint,
			CreatedAt: formatTime(now), ExpiresAt: formatTime(deadline),
		}
		c.codes[code] = &issuedCode{PairingCodeSession: session, deadline: deadline}
		return session, nil
	}
	return PairingCodeSession{}, errors.New("could not allocate a unique pairing code")
}

func (c *PairingController) SubmitCode(code, deviceName, clientIP string) (PendingPairingRequest, error) {
	code = strings.TrimSpace(code)
	if len(code) == 7 && code[3] == '-' {
		code = code[:3] + code[4:]
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.nowFn()
	session := c.codes[code]
	if session == nil || session.Used || !now.Before(session.deadline) {
		return PendingPairingRequest{}, errors.New("invalid, expired or used pairing code")
	}
	id, err := newID("pair_")
	if err != nil {
		return PendingPairingRequest{}, err
	}
	request := PendingPairingRequest{
		RequestID: id, Code: code, DeviceName: deviceName, ClientIP: clientIP,
		Fingerprint: session.Fingerprint, State: "pending", CreatedAt: formatTime(now), ExpiresAt: session.ExpiresAt,
	}
	session.Used = true
	c.pending = append(c.pending, request)
	return request, nil
}

func (c *PairingController) ListPending() []PendingPairingRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.pruneLocked(c.nowFn())
	return append([]PendingPairingRequest{}, c.pending...)
}

func (c *PairingController) Approve(requestID string) (PendingPairingRequest, error) {
	return c.decide(requestID, "approved")
}

func (c *PairingController) Reject(requestID string) (PendingPairingRequest, error) {
	return c.decide(requestID, "rejected")
}

func (c *PairingController) decide(requestID, state string) (PendingPairingRequest, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, request := range c.pending {
		if request.RequestID != requestID {
			continue
		}
		c.pending = slices.Delete(c.pending, i, i+1)
		if !c.nowFn().Before(c.codes[request.Code].deadline) {
			request.State = "expired"
			return request, errors.New("pairing request has expired")
		}
		request.State = state
		return request, nil
	}
	return PendingPairingRequest{}, errors.New("unknown pending pairing request")
}
