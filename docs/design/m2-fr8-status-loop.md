# M2 FR-8 Status loop — Model Functional Effect design

Profile: service

Standing M2 approval applies. Keep the four MCP tools unchanged. MCP read tools
stay read-only; mark_applied already permits pending/sent → applied. CLI preview
stays pending; explicit headless delivery marks the batch sent after stdin handoff.
A failed command can still have consumed its prompt, so it remains sent and is
never retried implicitly. A lost handoff-status response is reported explicitly.

## State map and inputs

Status policy: ready { annotations }. Inputs Sent { ids }, Resolve { id }.
Delivery adds MarkSent after AgentStarted; running still owns the child Scope.
Canvas retains the queue connection lifecycle and carries a delivered history.

## Transition table

| State                                                  | Input        | Guard                 | Next      | Commands                      |
| ------------------------------------------------------ | ------------ | --------------------- | --------- | ----------------------------- |
| ready                                                  | Sent         | all IDs exist         | unchanged | Write pending records as sent |
| ready                                                  | Sent         | sent/applied/resolved | unchanged | no downgrade                  |
| ready                                                  | Resolve      | applied               | unchanged | Write resolved                |
| ready                                                  | Resolve      | resolved              | unchanged | no-op                         |
| ready                                                  | Resolve      | pending/sent/absent   | unchanged | Reject                        |
| delivery ready                                         | AgentStarted | stdin handed off      | running   | MarkSent                      |
| Any other (state, input) pair: no change, no commands. |

## Invariants

monotonicStatus, preserveContext, userResolvesAppliedOnly, duplicateIsQuiet,
previewDoesNotSend. Generated sequences with shrinking exercise all statuses.

## Commands

| Command                                                                          | Cardinality        | Idempotent                           | Produces                         |
| -------------------------------------------------------------------------------- | ------------------ | ------------------------------------ | -------------------------------- |
| Write records                                                                    | one per changed ID | yes with ID and current status guard | persisted snapshot               |
| MarkSent                                                                         | one batch          | yes with IDs                         | success / tagged gateway failure |
| Reject                                                                           | one                | yes                                  | visible error                    |
| Batch sent updates serialize with edits and MCP apply/reply through the existing |
| store semaphore. Files are individually atomic; an IO error can leave a partial  |
| batch sent. Retrying Sent is safe; no automatic retry of the headless command.   |

## Call graph

```ts
frames send → stdin handoff → MarkSent → authenticated POST /__frames/status
  → shared store mutex → status step → atomic JSON writes → queue/changed
canvas WebSocket annotation/resolve → status step → same writer → snapshot
canvas queue refresh → pending snapshot + nonpending history/replies
MCP mark_applied → existing agent policy → same writer → queue/changed
Vite HMR → existing proxied Vite websocket → live iframe update
```

## Failures and requirements

| Node/capability        | Failure                               | Class          | Handling / test                                            |
| ---------------------- | ------------------------------------- | -------------- | ---------------------------------------------------------- |
| StatusStore            | invalid transition/missing ID         | domain outcome | conflict, no writes; real store + generated core tests     |
| StatusStore filesystem | IO / partial batch                    | escape hatch   | tagged StoreError; individual atomic writes, notifications |
| AgentGateway sent      | unauthorized/network/invalid response | escape hatch   | visible failure, no command retry; Layer fake + HTTP       |
| canvas connection      | disconnected                          | retry          | existing idempotent refresh/reconnect contract             |
| HMR                    | propagation                           | domain outcome | real Vite edit through canvas iframe browser contract      |

## Boundary

Canonical Effect Schema parses sent IDs and resolve requests; strict origin for
browser writes, token guard before all endpoints. Native CLI requests may omit
Origin. Bounded status request body (64 KiB), no new MCP tools. Snapshots carry
optional history for compatibility, with branded annotation IDs. Only applied
records show Resolve; sent/applied/resolved cannot edit/delete/reorder.

## Files

Daemon core status, store capability and HTTP adapter; delivery/gateway additions;
protocol queue additions; canvas queue history UI; core properties, real store,
CLI/HTTP and live HMR browser contracts. No dependency changes.

## Open questions

None. Sent means stdin was handed to an explicitly chosen process, not a claim
that it successfully edited code. MCP get/list remain read-only; MCP clients may
apply a pending record directly. Linux remains the tested process platform.
