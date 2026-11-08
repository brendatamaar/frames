# M2 FR-6 Queue — Model Functional Effect design

Profile: service

Approved under standing M2 design approval. Scope: list pending annotations,
edit their comments, delete them and persist their ordering. Keep annotation v1
unchanged. Transport from canvas to daemon is native WebSocket as planned.

## State map

Daemon policy: ready { annotations, order }, loaded from the store under its
write semaphore for every operation. Order is a list of validated annotation IDs.
The UI's pending view is derived from these values, never a second source of truth.

Canvas connection: idle; connecting { attempt }; loading { attempt, pending };
ready { attempt, items }; waiting { attempt, pending, items }; rejected { attempt,
items, reason }; offline { attempt, items, reason }; disposed. Preserve items
while reconnecting; match response request IDs and connection attempts.

## Inputs

Daemon: Refresh, ChangeComment { id, comment }, Discard { id }, Order { ids }.
Boundary parses protocol queue requests into these domain operations.
Canvas: Start, Opened, Snapshot, Changed, Error, Closed, Reconnect, UserOperation,
Dispose. IO results carry the local connection attempt; replies echo request IDs.

## Transition table

| State                                        | Input            | Guard                                              | Next                    | Commands                                 |
| -------------------------------------------- | ---------------- | -------------------------------------------------- | ----------------------- | ---------------------------------------- |
| daemon ready                                 | Refresh          | always                                             | unchanged               | Snapshot pending queue                   |
| daemon ready                                 | ChangeComment    | existing pending, bounded nonblank comment         | unchanged               | WriteAnnotation or Snapshot if unchanged |
| daemon ready                                 | Discard          | existing pending                                   | unchanged               | DeleteAnnotation                         |
| daemon ready                                 | Discard          | absent ID                                          | unchanged               | Snapshot (idempotent)                    |
| daemon ready                                 | Order            | exact unique current pending IDs                   | unchanged               | WriteOrder or Snapshot if unchanged      |
| daemon ready                                 | invalid mutation | sent/applied/resolved or invalid order/comment     | unchanged               | Reject                                   |
| UI idle                                      | Start            | always                                             | connecting next attempt | OpenSocket                               |
| UI connecting                                | Opened           | current attempt                                    | loading                 | Send Refresh                             |
| UI loading/ready/waiting/rejected            | Snapshot         | current attempt, pending reply matched when needed | ready or waiting        | none                                     |
| UI loading/ready/waiting/rejected            | Changed          | current attempt                                    | unchanged               | Send Refresh                             |
| UI ready/rejected                            | UserOperation    | valid local input                                  | waiting                 | Send operation                           |
| UI loading/ready/waiting/rejected            | Error            | current pending reply or current connection        | rejected                | none                                     |
| UI connecting/loading/ready/waiting/rejected | Closed           | current attempt                                    | offline                 | ScheduleReconnect                        |
| UI offline                                   | Reconnect        | current attempt                                    | connecting next attempt | OpenSocket                               |
| any UI except disposed                       | Dispose          | always                                             | disposed                | CloseSocket                              |

Any other (state, input) pair: no change, no commands. Stale socket results do
not affect a new connection. A failed mutation retains the displayed queue and
comment form content; no optimistic destructive changes.

## Invariants

- pendingOnly: snapshots contain only pending annotations.
- exactOrder: every pending ID occurs exactly once after ordering.
- preserveRecords: edits change only the comment; ordering changes no annotation.
- noDeliveredMutation: sent/applied/resolved records cannot be edited or deleted.
- idempotentDelete: deleting an absent ID has no write command.
- staleConnectionQuiet: old connection events have no effect.
- disposedIsQuiet: no commands after disposal.
- reconnectOnce: one reconnect timer per closed attempt; late timers ignored.
- atomicUpdates: queue JSON/annotation updates are temp-write then rename.

## Commands

| Command           | Cardinality                         | Idempotent                     | Produces                       |
| ----------------- | ----------------------------------- | ------------------------------ | ------------------------------ |
| Snapshot          | one                                 | yes                            | queue response                 |
| WriteAnnotation   | one                                 | yes with ID/comment            | updated snapshot or StoreError |
| DeleteAnnotation  | one                                 | yes with ID                    | updated snapshot or StoreError |
| WriteOrder        | one                                 | yes with exact IDs             | updated snapshot or StoreError |
| Reject            | one                                 | yes                            | queue error response           |
| OpenSocket        | one resource per attempt            | no                             | Opened/Closed                  |
| Send              | one request with derived request ID | depends on operation, as above | Snapshot/Error                 |
| ScheduleReconnect | one timer per closed attempt        | yes with attempt               | Reconnect                      |
| CloseSocket       | one                                 | yes                            | none                           |

## Call graph

```ts
// Production
canvas QueuePanel → DOM boundary → client core → WebSocket interpreter
  → /__frames/queue → token + same-origin handshake → protocol Schema boundary
  → QueueStore operation → load current records/order under semaphore
  → daemon queue policy → atomic filesystem interpreter → snapshot reply
AnnotationStore.create / queue mutation → scoped watchers → queue-changed event
canvas changed event → client core → Refresh → current snapshot
connection close → Scope finalization → unsubscribe watcher

// Tests
generated daemon/client sequences → pure steps/run with shrinking
QueueStore contract → Layer memory fake and real temporary project
socket contract → real local daemon: auth, schema errors, mutation, notifications, close
Playwright → queue edits/deletes/reorder, reload persistence, inspector-save updates
```

## Failures

| Node             | Failure                            | Class          | Handling                                               |
| ---------------- | ---------------------------------- | -------------- | ------------------------------------------------------ |
| socket handshake | missing token/foreign Origin       | domain outcome | deny before upgrade                                    |
| request boundary | invalid JSON/tag/ID/comment/order  | domain outcome | tagged queue error; no writes                          |
| queue policy     | stale order or nonpending mutation | domain outcome | Reject; preserve data                                  |
| store            | corrupt record/order, IO failure   | escape hatch   | StoreError; preserve committed documents; report error |
| transport        | daemon unavailable/closed          | domain outcome | offline state; one-second reconnect command            |
| result boundary  | malformed reply                    | domain outcome | visible error; close/reconnect                         |
| interpreter      | impossible command/state           | die            | surface defect                                         |

## Requirements

| Capability              | Live                                   | Test                             | Contract                                                          |
| ----------------------- | -------------------------------------- | -------------------------------- | ----------------------------------------------------------------- |
| QueueStore              | shared filesystem layer and semaphore  | Layer fake + real project        | list/edit/delete/reorder, exact order, nonpending refusal, faults |
| change subscription     | scoped store listener                  | Layer fake + real store          | create/mutation notification, unsubscribe on close                |
| queue socket            | Bun listener behind ProxyService       | real HTTP/WS fixture             | token/origin gate, FIFO requests, request ID echo, close cleanup  |
| browser transport/timer | WebSocket and setTimeout shell adapter | pure model + browser integration | reconnect and stale-result guards, unmount cleanup                |

No dependency additions. Verify Schema unions and Effect service/Scope APIs
against installed definitions. The store remains one daemon writer per project.

## Boundary

| Source           | Parser                                    | Produces                      | Rejects                                                  |
| ---------------- | ----------------------------------------- | ----------------------------- | -------------------------------------------------------- |
| WS text          | shared QueueRequest Schema + input mapper | daemon operation + request ID | binary/oversized frames, malformed JSON, bad ID/tag      |
| disk order       | versioned QueueOrder Schema               | ID order                      | corrupt/duplicate IDs, symlinked file                    |
| disk annotations | existing Annotation boundary              | current records               | corrupt or unsafe records                                |
| WS result        | protocol decode helper                    | client input                  | malformed tag/annotation/response ID                     |
| comment form     | bounded text reader                       | ChangeComment                 | empty or >10,000 characters                              |
| reorder buttons  | current rendered IDs                      | Order                         | out-of-range movement; server validates exact membership |

## Files

Protocol schemas/types/codecs for queue requests, responses and order metadata.
Daemon core/queue.ts; shell QueueStore/socket implementation and contracts.
Canvas core/queue.ts; shell connection adapter, QueuePanel and property tests.
Existing CLI/proxy wiring, store notifications and screenshot read endpoint.
README, protocol/dependency notes, PLAN checkbox/log and task commit after checks.

## Persistence and limits

`.frames/queue.json` contains `{ version: 1, ids: [...] }`. Unlisted new pending
records append in createdAt/ID order. Obsolete IDs are ignored when deriving the
pending view; an explicit reorder must match the current pending set exactly.
Screenshot responses use generated ID paths after validating the record; never
serve arbitrary filesystem paths. Delete removes the image and annotation; an
annotation-delete failure restores the image before reporting failure.

## Open questions

None requiring a stop under standing approval. UI uses up/down controls for
accessible ordering; frame arranging remains independent of annotation ordering.
Delivery and status transitions remain FR-7/FR-8, not part of this task.

## Implementation notes

Replies echo a validated request ID derived by the client core from its connection
attempt and request sequence. Mutations wait for their own reply; change events
request fresh data. Queue socket scopes release subscriptions and accepted jobs
on close/shutdown. The existing Bun proxy stop behavior is retained; awaiting
its stop promise stalled the established WS contract despite closed connections.
Queue subscription/job finalization is awaited independently, and real port/WS
cleanup contracts remain required. No upstream proxy behavior gate is weakened.

Canvas and daemon now declare their internal MIT protocol workspace dependency
directly because they consume runtime queue codecs; no external dependency added.
