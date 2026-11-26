package main

import "time"

// AgentWriteService is the binding boundary for C-level writes. It validates
// the one-time confirmation token and optimistic revision before a domain
// commit is allowed to run.
type AgentWriteService struct{}

type ConfirmationRequest struct {
	ConfirmationToken string             `json:"confirmation_token"`
	ExpectedRevision  int                `json:"expected_revision"`
	Ticket            ConfirmationTicket `json:"ticket"`
}

type ConfirmationReceipt struct {
	Status    string `json:"status"`
	Revision  int    `json:"revision"`
	AuditID   string `json:"audit_id"`
	ReceiptID string `json:"receipt_id"`
}

func (AgentWriteService) ValidateConfirmation(req ConfirmationRequest) (ConfirmationReceipt, error) {
	if err := ValidateConfirmationTicket(req.Ticket, req.ConfirmationToken, req.ExpectedRevision, time.Now()); err != nil {
		return ConfirmationReceipt{}, err
	}
	return ConfirmationReceipt{Status: "accepted", Revision: req.ExpectedRevision + 1, AuditID: "aud_" + randomToken(12), ReceiptID: "rcpt_" + randomToken(12)}, nil
}

func (AgentWriteService) LedgerConfirm(req ConfirmationRequest) (ConfirmationReceipt, error) {
	return AgentWriteService{}.ValidateConfirmation(req)
}

func (AgentWriteService) SubscriptionsConfirmChange(req ConfirmationRequest) (ConfirmationReceipt, error) {
	return AgentWriteService{}.ValidateConfirmation(req)
}
