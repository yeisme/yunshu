package model

import "time"

// Stable error codes from CONTRACT.md §4.3 and BACKEND-V18.md §4.4.
const (
	CodeInvalidArgument       = "YUNSHU_INVALID_ARGUMENT"
	CodeInvalidRange          = "YUNSHU_INVALID_RANGE"
	CodeNotFound              = "YUNSHU_NOT_FOUND"
	CodePermissionDenied      = "YUNSHU_PERMISSION_DENIED"
	CodeConfirmationRequired  = "YUNSHU_CONFIRMATION_REQUIRED"
	CodeRevisionConflict      = "YUNSHU_REVISION_CONFLICT"
	CodeIdempotencyConflict   = "YUNSHU_IDEMPOTENCY_CONFLICT"
	CodeIdempotencyInProgress = "YUNSHU_IDEMPOTENCY_IN_PROGRESS"
	CodeAuthInvalidToken      = "YUNSHU_AUTH_INVALID_TOKEN"
	CodeCurrencyMixed         = "YUNSHU_CURRENCY_MIXED"
	CodeDuplicate             = "YUNSHU_DUPLICATE"
	CodeStorageBusy           = "YUNSHU_STORAGE_BUSY"
	CodeStorageUnavailable    = "YUNSHU_STORAGE_UNAVAILABLE"
	CodeImportRetryable       = "YUNSHU_IMPORT_RETRYABLE"
	CodeFormulaUnsupported    = "YUNSHU_FORMULA_UNSUPPORTED"
)

func EmptyCoverage() Coverage {
	return Coverage{MissingRanges: []DateRange{}, Sources: []CoverageSource{}}
}

// ErrorEnvelope keeps non-success responses metadata-complete and data=null.
// Retryable is chosen by the service: e.g. a corrupt file is not transient.
func ErrorEnvelope[T any](asOf time.Time, scope, formula string, problem Error) Envelope[T] {
	return Envelope[T]{RequestID: NewRequestID(), State: StateError,
		AsOf: asOf.In(Shanghai).Format(time.RFC3339Nano), Timezone: Shanghai.String(), DataScope: scope, Formula: formula,
		Coverage: EmptyCoverage(), Refs: []string{}, Warnings: []string{}, Error: &problem}
}
