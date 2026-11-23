package ledger

import (
	"time"

	"yunshu/internal/model"
)

// Reader is the repository boundary. A call returns a single ledger snapshot.
type Reader interface {
	Dataset(asOf time.Time) (*Dataset, error)
}

// ReaderFunc adapts a snapshot provider (including a fixed demo snapshot).
type ReaderFunc func(time.Time) (*Dataset, error)

func (f ReaderFunc) Dataset(asOf time.Time) (*Dataset, error) { return f(asOf) }

// Query owns the snapshot and read-error boundary. All fields of an intent
// come from one snapshot, and even a read failure uses the original as_of.
func Query[T any](reader Reader, asOf time.Time, scope string, project func(*Dataset) model.Envelope[T]) model.Envelope[T] {
	d, err := reader.Dataset(asOf)
	if err != nil {
		return ReadError[T](asOf, scope, Formula, err)
	}
	return project(d)
}

// TodayEnvelope is the shared entry point used by native and WebView.
func TodayEnvelope(reader Reader, asOf time.Time) model.Envelope[model.LedgerTodayPayload] {
	return Query(reader, asOf, ConfirmedScope, (*Dataset).ContractToday)
}

func TodayError(asOf time.Time, err error) model.Envelope[model.LedgerTodayPayload] {
	return ReadError[model.LedgerTodayPayload](asOf, ConfirmedScope, Formula, err)
}
