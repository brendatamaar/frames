# M2 FR-5 Annotate — Model Functional Effect design

Profile: service

Approved under standing M2 approval. Scope: comment and automatic context/screenshot
capture, atomically persisted as annotation v1. Queue editing/delivery remain later
M2 tasks. Keep one annotation per selected element, with a shared comment.

## State map

Inspector submission states: idle; capturing { batch, index }; saving { batch,
index, payload }; captureFailed { batch, index, reason }; saveFailed { batch,
index, payload, reason }; complete { ids }; disposed. A batch holds validated
immutable drafts; ID and timestamp are supplied by shell inputs. Each successful
save advances the index. Failed saves retain the exact payload for retry.
Daemon creation is stateless policy plus an AnnotationStore capability.

## Inputs

Begin { drafts }, Captured { id, screenshotData? }, CaptureFailed { id, reason },
Saved { id }, SaveFailed { id, reason }, Retry, Dispose. Match result IDs against
the current draft; late or duplicate results never advance a different draft.
Empty comments/selections and invalid routes/viewports are rejected at boundaries.

## Transition table

| From                | Input         | Guard                        | To             | Commands                 |
| ------------------- | ------------- | ---------------------------- | -------------- | ------------------------ |
| idle/complete       | Begin         | nonempty unique valid drafts | capturing      | Capture first            |
| capturing           | Captured      | matching ID                  | saving         | Persist exact payload    |
| capturing           | CaptureFailed | matching ID                  | captureFailed  | none                     |
| saving              | Saved         | matching ID, more targets    | capturing next | Capture next             |
| saving              | Saved         | matching ID, last target     | complete       | none                     |
| saving              | SaveFailed    | matching ID                  | saveFailed     | none                     |
| captureFailed       | Retry         | always                       | capturing      | Capture current          |
| saveFailed          | Retry         | always                       | saving         | Persist retained payload |
| any except disposed | Dispose       | always                       | disposed       | none                     |

Any other (state, input) pair: no change, no commands. No automatic POST retries.
A user retry preserves annotation ID/timestamp and already completed targets.

## Invariants

- oneInFlight: at most one capture/save effect is emitted per transition.
- advanceOnlyAfterSave: index advances only on matching Saved.
- lateResultsQuiet: mismatched/duplicate results do not advance a batch.
- retrySamePayload: a failed save retries the identical payload and ID.
- completedNeverRepeated: prior targets are not captured/saved again on retry.
- disposedIsQuiet: no effects after disposal.
- atomicDocument: visible annotation JSON is complete, parseable v1.
- idempotentCreate: same ID/content repeats return the existing annotation;
  conflicting content is rejected without overwriting.
- safePaths: IDs and screenshot paths cannot escape target-project .frames.

## Commands

| Command | Cardinality                | Idempotent                               | Produces                 |
| ------- | -------------------------- | ---------------------------------------- | ------------------------ |
| Capture | one cropped PNG per target | yes                                      | Captured / CaptureFailed |
| Persist | one JSON POST per target   | yes with annotation ID and exact payload | Saved / SaveFailed       |

Browser capture uses lazy SnapDOM 3.7.0. Any degraded capture warning or export
failure requests the daemon browser fallback rather than silently saving missing
assets. Native fallback loads the proxied route at the original viewport and
requires matching bounded target HTML, selected computed styles and element size
before capture; state mismatches fail visibly instead of saving a different view.
No browser executable is downloaded at runtime. FRAMES_BROWSER selects the local
Chromium executable. The browser/page are owned by Effect Scopes and always closed.

## Call graph

```ts
// Production
inspector comment form → validate targets/comment → shell IDs/clock → submission step
  → Capture → fixed lazy capture module → SnapDOM cropped PNG or fallback request
  → Captured → submission step → Persist → POST /__frames/annotations
    → auth and same-origin gate → bounded JSON + protocol Schema boundary
    → absent screenshotData: BrowserCaptureService → scoped Chromium → matching element screenshot
    → AnnotationStore.create → validate PNG → temp files → atomic rename
    → response { id } → matching Saved → next target/complete

// Tests
generated submission sequences → step/run with invariants/shrinking
Store contract → Layer fake and real temporary project, duplicates/conflicts/faults
BrowserCapture contract → Layer fake + real local browser fixture, mismatch/failure/cleanup
real HTTP + inspector → comment → PNG/JSON on disk → bounded context assertions
```

## Failures

| Node              | Failure                                             | Class          | Handling                                                          |
| ----------------- | --------------------------------------------------- | -------------- | ----------------------------------------------------------------- |
| form/API boundary | invalid data, excessive body, foreign origin        | domain outcome | inline error or HTTP 400/403/413; no writes                       |
| DOM reader        | target disappeared or changed during capture        | domain outcome | CaptureFailed, preserve comment for retry                         |
| SnapDOM           | degraded image/export error                         | escape hatch   | explicit native-browser fallback                                  |
| native browser    | unavailable binary, mismatched route state, timeout | escape hatch   | tagged CaptureError; visible SaveFailed; preserve exact payload   |
| store             | duplicate same content                              | domain outcome | return existing ID                                                |
| store             | conflicting same ID                                 | domain outcome | tagged conflict; never overwrite                                  |
| filesystem        | read/write/rename failure                           | escape hatch   | tagged StoreError; cleanup temp files; preserve original document |
| interpreter       | impossible state/command                            | die            | surface defect                                                    |

## Requirements

| Capability            | Live                                         | Test                                     | Contract                                                                                      |
| --------------------- | -------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| AnnotationStore       | Effect Layer over node fs, serialized writes | Layer memory fake + real project fixture | create/read, same-content duplicate, conflict, atomic documents and IO failures               |
| BrowserCaptureService | playwright-core Chromium on Bun              | Layer fake + real browser                | crop PNG, session headers, mismatched DOM refusal, unavailable browser, scoped cleanup        |
| ProxyService          | existing Bun adapter                         | real local upstream                      | auth before API, JSON limits, same-origin mutation, no upstream forwarding of reserved routes |
| capture module        | separately bundled SnapDOM asset             | real browser fixture                     | lazy first capture, warning/failure fallback, cropped PNG                                     |
| IDs/clock             | shell crypto and Date                        | fixed values in properties               | valid ID/ISO timestamp, no reads in core                                                      |

Verify new Effect APIs against installed definitions. SnapDOM is MIT; Playwright
core is Apache-2.0 (already installed transitively); check metadata before direct
declaration. Store path defaults to daemon process working directory, the target
project. No screenshots/annotations are sent to external services.

## Boundary

| Source               | Parser                                        | Produces                        | Rejects                                                                            |
| -------------------- | --------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| selected DOM/comment | existing reader + draft constructor           | protocol CreateAnnotation input | blank/oversized comment, removed element, invalid route/viewport                   |
| HTTP JSON            | shared Effect Schema + production constraints | validated draft                 | invalid ID/date/status, unbounded HTML/styles/selector/geometry, nonrelative route |
| screenshot data      | PNG decoder and signature/dimension bounds    | bounded PNG bytes               | non-PNG, oversized data or dimensions                                              |
| API result           | small hand-written guard                      | Saved ID                        | wrong ID or malformed response                                                     |
| disk JSON            | Annotation Schema + path checks               | Annotation v1                   | corrupt/unrecognized data                                                          |
| browser target       | selector/HTML/style/size comparison           | verified crop                   | ambiguous/missing selector, differing state                                        |

No postMessage channel is introduced. Inspector imports protocol/types only.
API status is fixed to pending; screenshot paths are daemon-generated. The v1
annotation JSON shape remains unchanged; CreateAnnotation is a new API input.

## Files

- protocol schema/types: reusable draft input, canonical annotation shape unchanged.
- inspector core/submission.ts and property tests; shell form/capture/API adapter.
- inspector capture entry separately bundled into daemon canvas asset map.
- daemon core annotation policy, shell input boundary, store, browser capture,
  API handler and proxy wiring; Layer contracts plus real browser tests.
- README/protocol documentation, dependency record, PLAN checkbox/log and commit.

## Open questions and limits

Use per-target records for multi-select without changing v1. Native fallback
cannot reproduce arbitrary unsaved app state; it rejects mismatches explicitly.
Large or stateful targets that cannot be verified retain the comment for retry;
select a smaller element or enable a working in-page capture. Queue browsing and
management are FR-6. No automatic delivery or agent execution in this task.

## Implementation notes

- `Cancel` from either failed state returns to idle with no commands. Already
  saved targets remain; the comment is retained for a new submission.
- Submission refreshes DOM snapshots before capture and verifies bounded HTML,
  target size and selected styles before/after the lazy capture operation.
- Browser fallback uses only a trusted listener origin, never the request Host
  as a navigation destination. Session cookies are scoped to that origin;
  Frames cookies are HttpOnly. Application Authorization headers are not replayed
  to avoid leaking them through redirects/cross-origin resources. Stateful form,
  canvas/video/iframe and active-animation targets require in-page capture.
- Writes are serialized within the store service and uninterruptible through
  commit/cleanup. Concurrent independent daemons writing the same project are
  outside this service's ownership contract. Symlinked directories/files and
  missing screenshot records are rejected explicitly.
- Bun resolves the canonical protocol Schema from source via its package export
  condition, so unit tests run before builds without stale Schema exports. Node
  continues using the built package entry; its smoke test remains required.
