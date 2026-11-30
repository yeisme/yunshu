package app

import (
	"database/sql"
	"errors"
	"strings"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Stable YUNSHU_* machine error codes (spec/error-and-degradation.md §2,
// spec/agent-api.md §6, spec/BACKEND-V18.md §4.4).
const (
	CodeInvalidArgument         = model.CodeInvalidArgument
	CodeInvalidRange            = model.CodeInvalidRange
	CodeNotFound                = model.CodeNotFound
	CodePermissionDenied        = model.CodePermissionDenied
	CodeConfirmationRequired    = model.CodeConfirmationRequired
	CodeRevisionConflict        = model.CodeRevisionConflict
	CodeIdempotencyConflict     = model.CodeIdempotencyConflict
	CodeIdempotencyInProgress   = model.CodeIdempotencyInProgress
	CodeAuthInvalidToken        = model.CodeAuthInvalidToken
	CodeCurrencyMixed           = model.CodeCurrencyMixed
	CodeDuplicate               = model.CodeDuplicate
	CodeStorageBusy             = model.CodeStorageBusy
	CodeStorageUnavailable      = model.CodeStorageUnavailable
	CodeImportRetryable         = model.CodeImportRetryable
	CodeFormulaUnsupported      = model.CodeFormulaUnsupported
	CodeAuditWriteFailed        = "YUNSHU_AUDIT_WRITE_FAILED"
	CodeAuditChainBroken        = "YUNSHU_AUDIT_CHAIN_BROKEN"
	CodePhysicalDeleteForbidden = "YUNSHU_PHYSICAL_DELETE_FORBIDDEN"
	CodeVentureShareExceeded    = "YUNSHU_VENTURE_SHARE_EXCEEDED"
	CodeReimbursementExceeded   = "YUNSHU_REIMBURSEMENT_EXCEEDED"
)

// Domain sentinel errors for errors.Is checks across entrypoints.
var (
	ErrInvalidArgument       = errors.New(CodeInvalidArgument)
	ErrNotFound              = errors.New(CodeNotFound)
	ErrRevisionConflict      = errors.New(CodeRevisionConflict)
	ErrIdempotencyConflict   = errors.New(CodeIdempotencyConflict)
	ErrPermissionDenied      = errors.New(CodePermissionDenied)
	ErrConfirmationRequired  = errors.New(CodeConfirmationRequired)
	ErrDuplicate             = errors.New(CodeDuplicate)
	ErrStorageBusy           = errors.New(CodeStorageBusy)
	ErrStorageUnavailable    = errors.New(CodeStorageUnavailable)
	ErrAuditWriteFailed      = errors.New(CodeAuditWriteFailed)
	ErrAuditChainBroken      = errors.New(CodeAuditChainBroken)
	ErrVentureShareExceeded  = errors.New(CodeVentureShareExceeded)
	ErrReimbursementExceeded = errors.New(CodeReimbursementExceeded)
)

var codeToSentinel = map[string]error{
	CodeInvalidArgument:       ErrInvalidArgument,
	CodeNotFound:              ErrNotFound,
	CodeRevisionConflict:      ErrRevisionConflict,
	CodeIdempotencyConflict:   ErrIdempotencyConflict,
	CodePermissionDenied:      ErrPermissionDenied,
	CodeConfirmationRequired:  ErrConfirmationRequired,
	CodeDuplicate:             ErrDuplicate,
	CodeStorageBusy:           ErrStorageBusy,
	CodeStorageUnavailable:    ErrStorageUnavailable,
	CodeAuditWriteFailed:      ErrAuditWriteFailed,
	CodeAuditChainBroken:      ErrAuditChainBroken,
	CodeVentureShareExceeded:  ErrVentureShareExceeded,
	CodeReimbursementExceeded: ErrReimbursementExceeded,
}

var codeCategory = map[string]string{
	CodeInvalidArgument:         "validation",
	CodeInvalidRange:            "validation",
	CodeNotFound:                "not_found",
	CodePermissionDenied:        "permission",
	CodeConfirmationRequired:    "confirmation",
	CodeRevisionConflict:        "conflict",
	CodeIdempotencyConflict:     "conflict",
	CodeIdempotencyInProgress:   "conflict",
	CodeAuthInvalidToken:        "auth",
	CodeCurrencyMixed:           "validation",
	CodeDuplicate:               "conflict",
	CodeStorageBusy:             "storage",
	CodeStorageUnavailable:      "storage",
	CodeImportRetryable:         "import",
	CodeFormulaUnsupported:      "validation",
	CodeAuditWriteFailed:        "audit",
	CodeAuditChainBroken:        "audit",
	CodePhysicalDeleteForbidden: "permission",
	CodeVentureShareExceeded:    "validation",
	CodeReimbursementExceeded:   "validation",
}

var defaultMessages = map[string]string{
	CodeInvalidArgument:         "输入参数无效",
	CodeNotFound:                "找不到指定记录",
	CodePermissionDenied:        "当前入口无权执行该操作",
	CodeConfirmationRequired:    "该操作需要人工确认",
	CodeRevisionConflict:        "数据版本已变化，请刷新后重试",
	CodeIdempotencyConflict:     "相同 idempotency_key 绑定了不同输入",
	CodeDuplicate:               "存在重复记录",
	CodeStorageBusy:             "本地数据库正在忙，请稍后重试",
	CodeStorageUnavailable:      "暂时无法访问本地账本存储",
	CodeAuditWriteFailed:        "审计事件写入失败，业务变更已回滚",
	CodeAuditChainBroken:        "审计哈希链校验失败",
	CodePhysicalDeleteForbidden: "禁止物理删除账目，请使用作废状态变更",
	CodeVentureShareExceeded:    "跨事业分摊比例之和超过 100%（10000 bp）",
	CodeReimbursementExceeded:   "报销申领或结清金额超过允许上限",
}

// AppError is the structured domain error returned by internal/app.
// It carries stable YUNSHU_* machine codes and retryability semantics for
// webview, native, CLI, and MCP adapters.
type AppError struct {
	Code      string            `json:"code"`
	Category  string            `json:"category"`
	Message   string            `json:"message"`
	Retryable bool              `json:"retryable"`
	Details   map[string]string `json:"details,omitempty"`
	Cause     error             `json:"-"`
}

func (e *AppError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

func (e *AppError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

func (e *AppError) Is(target error) bool {
	if e == nil || target == nil {
		return false
	}
	if sentinel, ok := codeToSentinel[e.Code]; ok && target == sentinel {
		return true
	}
	var other *AppError
	if errors.As(target, &other) {
		return other.Code == e.Code
	}
	return false
}

// NewError builds a structured AppError with stable YUNSHU_* code.
func NewError(code string, retryable bool, message string) *AppError {
	if message == "" {
		message = defaultMessages[code]
	}
	cat := codeCategory[code]
	if cat == "" {
		cat = "service"
	}
	return &AppError{
		Code:      code,
		Category:  cat,
		Message:   message,
		Retryable: retryable,
	}
}

// WrapError wraps a lower-level error into a structured AppError.
func WrapError(code string, retryable bool, message string, cause error) *AppError {
	e := NewError(code, retryable, message)
	e.Cause = cause
	return e
}

// WithDetail attaches non-sensitive diagnostic metadata (e.g. field, entry_id).
func (e *AppError) WithDetail(key, value string) *AppError {
	if e.Details == nil {
		e.Details = map[string]string{}
	}
	e.Details[key] = value
	return e
}

// MapError translates store/SQL/domain errors into stable YUNSHU_* AppErrors.
func MapError(err error) *AppError {
	if err == nil {
		return nil
	}
	var ae *AppError
	if errors.As(err, &ae) {
		return ae
	}
	switch {
	case errors.Is(err, store.ErrRevisionConflict), errors.Is(err, ErrRevisionConflict):
		return WrapError(CodeRevisionConflict, false, "", err)
	case errors.Is(err, store.ErrIdempotencyConflict), errors.Is(err, ErrIdempotencyConflict):
		return WrapError(CodeIdempotencyConflict, false, "", err)
	case errors.Is(err, store.ErrReviewNotFound), errors.Is(err, store.ErrVentureNotFound), errors.Is(err, store.ErrClassificationRuleNotFound), errors.Is(err, sql.ErrNoRows), errors.Is(err, ErrNotFound):
		return WrapError(CodeNotFound, false, "", err)
	case errors.Is(err, store.ErrVentureShareExceeded), errors.Is(err, ErrVentureShareExceeded):
		return WrapError(CodeVentureShareExceeded, false, "", err)
	case errors.Is(err, store.ErrReviewTicket), errors.Is(err, ErrConfirmationRequired):
		return WrapError(CodeConfirmationRequired, false, "", err)
	case errors.Is(err, store.ErrDraftPermission), errors.Is(err, ErrPermissionDenied):
		return WrapError(CodePermissionDenied, false, "", err)
	case errors.Is(err, store.ErrDraftDuplicate), errors.Is(err, ErrDuplicate):
		return WrapError(CodeDuplicate, false, "", err)
	case errors.Is(err, store.ErrDraftInvalid), errors.Is(err, store.ErrVentureInvalid), errors.Is(err, store.ErrClassificationRuleInvalid), errors.Is(err, ErrInvalidArgument):
		return WrapError(CodeInvalidArgument, false, err.Error(), err)
	case errors.Is(err, ErrAuditWriteFailed):
		return WrapError(CodeAuditWriteFailed, false, "", err)
	case errors.Is(err, ErrAuditChainBroken):
		return WrapError(CodeAuditChainBroken, false, "", err)
	}

	msg := err.Error()
	lower := strings.ToLower(msg)
	if strings.Contains(lower, "database is locked") || strings.Contains(lower, "sqlite_busy") || strings.Contains(lower, "busy") {
		return WrapError(CodeStorageBusy, true, "", err)
	}
	if strings.Contains(lower, "database is closed") || strings.Contains(lower, "not ready") || strings.Contains(lower, "unavailable") {
		return WrapError(CodeStorageUnavailable, true, "", err)
	}

	for code := range codeCategory {
		if strings.Contains(msg, code) {
			retry := code == CodeStorageBusy || code == CodeStorageUnavailable || code == CodeImportRetryable
			return WrapError(code, retry, msg, err)
		}
	}

	return WrapError(CodeStorageUnavailable, true, "写入失败，请稍后重试", err)
}

// ErrorCode extracts the YUNSHU_* machine code from any error, or "" if nil.
func ErrorCode(err error) string {
	if err == nil {
		return ""
	}
	return MapError(err).Code
}
