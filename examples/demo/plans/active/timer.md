---
kind: exec-plan
schema: game
schemaVersion: 2
strategy: { delivery: commit, target: main }
---

# Round timer

- **Plan type:** feature
- **ID:** PLAN-20261213-TIMER
- **Status:** active
- **Priority:** P2

## 1. Goal {#goal}

Let players pause a timed round.

## 2. Scope {#scope}

Pause and resume an offline round.

## 3. Stages {#stages}

| ST-01 | Freeze timer | None | 20 | 0 | 20 | - | Pending |
| ST-02 | Restore timer | ST-01 | 15 | 1 | 16 | - | Pending |

## 4. Checks {#checks}

| CHECK-01 | Clock stays frozen | Pending |
| CHECK-02 | Resume preserves remaining time | Pending |

## 5. Architecture {#architecture}

Freeze the monotonic timer and store the remaining duration.

## 6. Risks {#risks}

Avoid counting paused time twice.

## 7. Requirements {#requirements}

| FR-01 | Pause round |
| FR-02 | Resume round |

## 8. Traceability {#traceability}

FR-01 → ST-01 → CHECK-01
FR-02 → ST-02 → CHECK-02

## 9. Evidence {#evidence}

Synthetic observation PRIVATE-RUN-17. The timer stayed frozen for 10 seconds. Delivery is unverified.

## 10. Limits {#limits}

Offline only.

## 11. Controls {#controls}

Use the pause key.
