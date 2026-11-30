package main

// reportsAuditTools returns the existing report and audit registry entries.
// Their v1 definitions remain in tools.go alongside the shared report
// rendering and audit query helpers.
func reportsAuditTools() []registeredTool {
	out := make([]registeredTool, 0, 2)
	for _, tool := range v1Registry {
		if tool.def.Name == toolReportsGenerate || tool.def.Name == toolAuditQuery {
			out = append(out, tool)
		}
	}
	return out
}
