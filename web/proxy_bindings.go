package main

import (
	"context"

	"yunshu/internal/netproxy"
)

// SyncProxy exposes native proxy profile management, LAN bypass rules, connectivity probing,
// and allowlisted HTTP relay requests over the configured proxy transport.
type SyncProxy struct{}

func (SyncProxy) Config() (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.Config")
	return shared.GetSyncProxyConfig()
}

func (SyncProxy) UpdateSettings(req netproxy.UpdateProxySettingsRequest) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.UpdateSettings")
	return shared.UpdateSyncProxySettings(req)
}

func (SyncProxy) SaveProfile(req netproxy.SaveProxyProfileRequest) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.SaveProfile")
	return shared.SaveSyncProxyProfile(req)
}

func (SyncProxy) DeleteProfile(id string) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.DeleteProfile")
	return shared.DeleteSyncProxyProfile(id)
}

func (SyncProxy) TestConnection(req netproxy.TestProxyRequest) (netproxy.ProxyTestResult, error) {
	logCall("SyncProxy.TestConnection")
	return shared.TestSyncProxy(context.Background(), req)
}

func (SyncProxy) RelayAuthRequest(req netproxy.RelayRequest) (netproxy.RelayResponse, error) {
	logCall("SyncProxy.RelayAuthRequest")
	return shared.RelayAuthRequest(req)
}

func (SyncProxy) PingAllProfiles(targetURL string) ([]netproxy.ProxyProfileProbeResult, error) {
	logCall("SyncProxy.PingAllProfiles")
	return shared.PingAllProxyProfiles(targetURL)
}
