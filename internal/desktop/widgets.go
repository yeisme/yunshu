package desktop

import (
	"context"
	"errors"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/mobilebridge"
	"yunshu/internal/widgets"
)

const codeUnsupported = "YUNSHU_UNSUPPORTED"

func (s *Service) mobileBridge() *mobilebridge.Bridge {
	s.widgetsMu.Lock()
	b := s.widgetsBridge
	if b == nil {
		b = mobilebridge.New(mobilebridge.Options{})
		s.widgetsBridge = b
	}
	s.widgetsMu.Unlock()
	return b
}

func (s *Service) getWidgetsManager() (*widgets.Manager, error) {
	st, err := s.rt.Store()
	if err != nil {
		return nil, app.NewError(app.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, errStoreNotReady()
	}
	dbPath := strings.TrimSpace(st.Path())
	profileID := s.activeProfileIDForStore(st)

	s.widgetsMu.Lock()
	defer s.widgetsMu.Unlock()

	if s.widgetsMgr != nil &&
		s.widgetsStore == st &&
		s.widgetsDBPath == dbPath &&
		s.widgetsProfile == profileID {
		return s.widgetsMgr, nil
	}
	if s.widgetsMgr != nil {
		s.widgetsMgr.Stop()
		s.widgetsMgr = nil
	}
	bridge := s.widgetsBridge
	if bridge == nil {
		bridge = mobilebridge.New(mobilebridge.Options{})
		s.widgetsBridge = bridge
	}

	mgr, err := widgets.NewManager(st, widgets.ManagerOptions{
		ProfileID:    profileID,
		Clock:        s.rt.Clock(),
		NotifyBridge: bridge.NotifyHook(),
		SyncSummaryProvider: func(ctx context.Context) (*widgets.WidgetSyncSummary, error) {
			status, serr := s.SyncStatus(ctx)
			if serr != nil {
				return nil, serr
			}
			return &widgets.WidgetSyncSummary{
				Mode:               status.Mode,
				Status:             status.Status,
				LastSyncedAt:       status.LastSyncedAt,
				PendingPushCount:   status.PendingPushCount,
				OpenConflictsCount: status.OpenConflictsCount,
			}, nil
		},
	})
	if err != nil {
		return nil, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	s.widgetsStore = st
	s.widgetsDBPath = dbPath
	s.widgetsProfile = profileID
	s.widgetsMgr = mgr
	return mgr, nil
}

// WidgetsGetSnapshot returns the current cached or freshly materialized WidgetSnapshotV1.
func (s *Service) WidgetsGetSnapshot(ctx context.Context) (widgets.WidgetSnapshotV1, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.getWidgetsManager()
	if err != nil {
		return widgets.WidgetSnapshotV1{}, err
	}
	snap, err := mgr.GetSnapshot(ctx)
	if err != nil {
		return widgets.WidgetSnapshotV1{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	return snap, nil
}

// WidgetsRefreshSnapshot rebuilds WidgetSnapshotV1 from live SQLite data, atomically writes
// widget_snapshot.json, and publishes to the native OS widget container via mobilebridge.
func (s *Service) WidgetsRefreshSnapshot(ctx context.Context) (widgets.WidgetSnapshotV1, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.getWidgetsManager()
	if err != nil {
		return widgets.WidgetSnapshotV1{}, err
	}
	snap, err := mgr.Refresh(ctx)
	if err != nil {
		return widgets.WidgetSnapshotV1{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	return snap, nil
}

// WidgetsGetPrefs returns persisted widget preferences (privacy_masked, currency, quick_presets).
func (s *Service) WidgetsGetPrefs(ctx context.Context) (widgets.WidgetPrefs, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.getWidgetsManager()
	if err != nil {
		return widgets.WidgetPrefs{}, err
	}
	prefs, err := mgr.GetPrefs()
	if err != nil {
		return widgets.WidgetPrefs{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	return prefs, nil
}

// WidgetsUpdatePrefs persists widget_prefs.json and immediately refreshes widget_snapshot.json
// so privacy mask and preset changes propagate immediately to OS widgets.
func (s *Service) WidgetsUpdatePrefs(ctx context.Context, prefs widgets.WidgetPrefs) (widgets.WidgetPrefs, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.getWidgetsManager()
	if err != nil {
		return widgets.WidgetPrefs{}, err
	}
	updated, err := mgr.UpdatePrefs(ctx, prefs)
	if err != nil {
		return widgets.WidgetPrefs{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	return updated, nil
}

// WidgetsScanQRCode invokes the native camera QR scanner on iOS/Android.
// On desktop builds it returns a structured YUNSHU_UNSUPPORTED error so the UI falls back
// gracefully to manual pairing URI paste or browser camera scanning.
func (s *Service) WidgetsScanQRCode(ctx context.Context) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	res, err := s.mobileBridge().ScanQRCode(ctx)
	if err != nil {
		if errors.Is(err, mobilebridge.ErrUnsupported) {
			return "", app.WrapError(codeUnsupported, false, "当前桌面平台不支持原生扫码，请手动粘贴配对链接或使用浏览器相机", err)
		}
		return "", app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	if res.Cancelled {
		return "", nil
	}
	return strings.TrimSpace(res.RawText), nil
}
