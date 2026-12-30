# TCT-004 — Verified protected launcher and rollout readiness

- Milestone / track: Integration/release
- Status: BLOCKED
- Owner: Unassigned
- Blocked by: TCT-002 and TCT-003 implemented and accepted on reviewed combined source; production approval separate
- Shared-file writer: Slot required

## Outcome
Verified portal end-to-end behavior, recorded go/no-go and rollback plan.

## Write boundary
Integration checks using authorized fixtures/environment; no production deployment or product routing changes unless separately approved.

## Acceptance and verification
- [ ] Positive and negative auth/grant/session/redirect/config tests; real browser on combined local backend, synthetic principals only. Exact package locks, migrations and safe env setup documented.
- [ ] Desktop/mobile/keyboard, product boundaries and failure states.
- [ ] Deployment/rollback plan, exact revision and applicable CI.
- [ ] Human security/release review; decision recorded.

Report PASS/FAIL/BLOCKED/NOT RUN. No live claim from preview. See [evaluation](../11_EVALUATION.md), [operations](../13_OPERATIONS.md), [workflow](README.md).
