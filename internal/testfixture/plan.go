package testfixture

import _ "embed"

//go:embed plan.json
var planJSON []byte

// PlanJSON returns an independent copy of the planning acceptance vectors.
func PlanJSON() []byte { return append([]byte(nil), planJSON...) }
