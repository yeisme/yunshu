# Planner.Coordinate v1

## Purpose

`Planner.Coordinate` is a read-only, in-memory scenario calculator for a shared monthly cash pool. It coordinates enabled travel, housing, vehicle, and other goals in one call. It does not create a draft, ticket, or persisted plan. Adoption remains a later confirmation workflow.

The calculation uses the fixed planning snapshot `2026-11-21T15:00:00+08:00` from the demo service. Repeating the same input against the same snapshot produces the same result.

## Input

`CoordinateInput` contains the enabled goal list, loan overrides, investment assumptions, and monthly cash-flow facts.

- Each goal supplies `goal_id`, `enabled`, `priority`, `target_date`, and `pace_minor`. Lower priority numbers receive the pool first. A zero pace derives a required monthly amount from the target date and investment return assumption.
- Loan overrides are keyed by `goal_id`. Housing overrides support down payment, provident-fund principal/rate/term, and commercial principal/rate/term. An override marks the affected rate source as `user_estimate`. Fixture values retain their fixture source.
- `investment.annual_rate` is a parameterized compound-return assumption. It does not recommend a product or asset. `allocation_ratio` scales the requested monthly contributions.
- `income_minor`, `outflow_minor`, `debt_service_minor`, and `emergency_fund_minor` are monthly or balance facts in minor currency units. A zero debt-service value uses the snapshot's existing debt-service value. Missing income or invalid cash-flow facts return `empty`.

## Output

`CoordinateResult` contains:

- `allocation`, with requested, allocated, shortfall, target date, projected date, and delay months for every enabled known goal.
- `conflicts`, which names the higher-priority source goal and the lower-priority target goal when the target is shorted by the shared pool. The shortfall is explicit and is never silently compressed into another allocation.
- `loan_impact`, with every selected loan's principal, rate, term, monthly payment, total interest, and rate source. It also reports DTI and emergency-fund months.
- `feasibility`, with `easy`, `adjust`, `unreal`, or `insufficient_data` and reasons.
- `assumptions`, `coverage`, `state`, and the fixed `as_of` value.

The pool capacity is

```text
income - outflow - existing debt service - selected loan payments
```

Allocations are sorted by priority and consume capacity in that order. A negative capacity is treated as zero for allocation while the feasibility reasons retain the debt-service deficit. Projected dates use the saved balance, auto inflow, monthly allocation, and the supplied annual return. If target-date or cash-flow coverage is missing, the result is `partial` or `empty` and no fabricated target date is emitted.

## Binding

The Go binding is exposed as `Planner.Coordinate`. `PlannerEnvelope.Coordinate` is also available for callers that need the metadata envelope. `web/src/mygo.ts` is generated with `bun run generate` and contains the matching TypeScript structures and bindings.

## Verification

The package tests cover three-goal pool contention, priority changes, mortgage-payment effects on the vehicle goal, provident/commercial loan changes, annual return assumptions of 0%, 2%, and 4%, DTI and emergency-fund effects, empty/partial coverage, and fixed-as-of repeatability.
