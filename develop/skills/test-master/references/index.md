# test-master references

| Subject | File | Open When |
|---|---|---|
| Unit | `unit-testing.md` | JUnit/MockK idioms, doubles, parametrized boundaries |
| Integration | `integration-testing.md` | Spring slices, Testcontainers |
| E2E | `e2e-testing.md` | Picking journeys; stable browser tests |
| Load | `performance-testing.md` | k6 load, stress, spike, soak |
| Security | `security-testing.md` | Auth and input-validation checklist |
| Reporting | `test-reports.md` | Report layout, finding, severity |
| QA practice | `qa-methodology.md` | Plans, design techniques, defects, gates |
| Automation | `automation.md` | Structure, CI layout |
| Test-first | `tdd-cycle.md` | Red-green-refactor, bug-fix flow |
| Smells | `test-smells.md` | Mock misuse, brittle or hollow tests |
| Case spec | `case-spec.md` | Reference mode file shape |

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Writes scaffolding, assertions, plan structure; finds coverage gaps | Confirm scope and edge cases; validate the tests match business intent |
| Suggests mocking strategies | Run the tests, share failure output, wire CI |
| Reference: writes the case file from the acceptance, records assumptions instead of asking | Nothing during the step — the next step executes the cases and overturns a wrong assumption |
