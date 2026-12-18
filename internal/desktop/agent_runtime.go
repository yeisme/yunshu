package desktop

import (
	"context"

	"yunshu/internal/agentrt"
)

// SetAgentEventSink installs a live event callback invoked whenever the native
// Agent runtime emits a streaming run event (plan, tool call, text delta, proposal, artifact).
func (s *Service) SetAgentEventSink(sink agentrt.EventSink) {
	s.agentRtMu.Lock()
	s.agentRtSink = sink
	s.agentRtMu.Unlock()
}

func (s *Service) agentRuntime() *agentrt.Manager {
	s.agentRtMu.Lock()
	defer s.agentRtMu.Unlock()
	if s.agentRtMgr == nil {
		s.agentRtMgr = agentrt.NewManager(s.rt, func(ev agentrt.RunEvent) {
			s.agentRtMu.Lock()
			sink := s.agentRtSink
			s.agentRtMu.Unlock()
			if sink != nil {
				sink(ev)
			}
		})
	}
	return s.agentRtMgr
}

func (s *Service) AgentWorkspace() (agentrt.WorkspaceSnapshot, error) {
	return s.agentRuntime().Workspace(context.Background())
}

func (s *Service) AgentListProviders() ([]agentrt.ProviderProfile, error) {
	return s.agentRuntime().ListProviders(context.Background())
}

func (s *Service) AgentSaveProvider(req agentrt.ProviderProfileSaveRequest) (agentrt.ProviderProfile, error) {
	return s.agentRuntime().SaveProvider(context.Background(), req)
}

func (s *Service) AgentDeleteProvider(profileID string) error {
	return s.agentRuntime().DeleteProvider(context.Background(), profileID)
}

func (s *Service) AgentTestProvider(req agentrt.ProviderTestRequest) (agentrt.ProviderTestResult, error) {
	return s.agentRuntime().TestProvider(context.Background(), req)
}

func (s *Service) AgentListProviderModels(req agentrt.ProviderTestRequest) ([]string, error) {
	return s.agentRuntime().ListProviderModels(context.Background(), req)
}

func (s *Service) AgentListSessions(includeArchived bool) ([]agentrt.SessionSummary, error) {
	return s.agentRuntime().ListSessions(context.Background(), includeArchived)
}

func (s *Service) AgentCreateSession(req agentrt.SessionCreateRequest) (agentrt.SessionSummary, error) {
	return s.agentRuntime().CreateSession(context.Background(), req)
}

func (s *Service) AgentRenameSession(sessionID, title string) (agentrt.SessionSummary, error) {
	return s.agentRuntime().RenameSession(context.Background(), sessionID, title)
}

func (s *Service) AgentArchiveSession(sessionID string) error {
	return s.agentRuntime().ArchiveSession(context.Background(), sessionID)
}

func (s *Service) AgentGetSession(sessionID string) (agentrt.SessionDetail, error) {
	return s.agentRuntime().GetSession(context.Background(), sessionID)
}

func (s *Service) AgentStartRun(req agentrt.RunStartRequest) (agentrt.RunSnapshot, error) {
	return s.agentRuntime().StartRun(context.Background(), req)
}

func (s *Service) AgentGetRun(runID string) (agentrt.RunSnapshot, error) {
	return s.agentRuntime().GetRun(context.Background(), runID)
}

func (s *Service) AgentPollRunEvents(runID string, afterEventID int64) (agentrt.RunEventsPage, error) {
	return s.agentRuntime().PollRunEvents(context.Background(), runID, afterEventID)
}

func (s *Service) AgentCancelRun(runID string) (agentrt.RunSnapshot, error) {
	return s.agentRuntime().CancelRun(context.Background(), runID)
}

func (s *Service) AgentRetryRun(runID string) (agentrt.RunSnapshot, error) {
	return s.agentRuntime().RetryRun(context.Background(), runID)
}

func (s *Service) AgentListArtifacts(sessionID string, limit int) ([]agentrt.ArtifactRecord, error) {
	return s.agentRuntime().ListArtifacts(context.Background(), sessionID, limit)
}

func (s *Service) AgentUpdateArtifact(artifactID string, req agentrt.ArtifactUpdateRequest) (agentrt.ArtifactRecord, error) {
	return s.agentRuntime().UpdateArtifact(context.Background(), artifactID, req)
}

func (s *Service) AgentDeleteArtifact(artifactID string) error {
	return s.agentRuntime().DeleteArtifact(context.Background(), artifactID)
}

func (s *Service) AgentListMemories(enabledOnly bool) ([]agentrt.MemoryRecord, error) {
	return s.agentRuntime().ListMemories(context.Background(), enabledOnly)
}

func (s *Service) AgentUpsertMemory(req agentrt.MemoryUpsertRequest) (agentrt.MemoryRecord, error) {
	return s.agentRuntime().UpsertMemory(context.Background(), req)
}

func (s *Service) AgentDeleteMemory(memoryID string) error {
	return s.agentRuntime().DeleteMemory(context.Background(), memoryID)
}
