package planning

import _ "embed"

//go:embed demo_plan.json
var defaultDemoPlanJSON []byte

// DefaultDemoPlanJSON returns a copy of the embedded deterministic demo planning snapshot.
func DefaultDemoPlanJSON() []byte {
	out := make([]byte, len(defaultDemoPlanJSON))
	copy(out, defaultDemoPlanJSON)
	return out
}

// DefaultDemo returns a planning Service initialized from the embedded demo snapshot.
func DefaultDemo() *Service {
	return NewDemo(defaultDemoPlanJSON)
}
