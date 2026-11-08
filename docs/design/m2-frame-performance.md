# M2 frame performance — Model Functional Effect design

Profile: service

Standing M2 approval applies. IntersectionObserver measures actual visible frame
bounds against the canvas workspace. Offscreen frames capture a viewport snapshot
using the existing lazy screenshot asset and then unload their iframe. Returning
to view restores a fresh live app. Snapshot failure retains the live iframe and
shows an explicit reason; it never replaces an app with an empty image.

## State map and inputs

loading { visibility, attempt }; live { attempt }; capturing { attempt };
paused { attempt, image }; unavailable { attempt, reason }; disposed.
Visibility is the named union visible/hidden. Snapshot and attempt are branded.
Inputs: Visibility, Loaded, Captured(attempt,image), Failed(attempt,reason), Dispose.

## Transition table

| From        | Input               | Guard            | To                      | Commands |
| ----------- | ------------------- | ---------------- | ----------------------- | -------- |
| loading     | Visibility          | any              | loading with visibility | none     |
| loading     | Loaded              | visible          | live                    | none     |
| loading     | Loaded              | hidden           | capturing(next attempt) | Capture  |
| live        | Visibility(hidden)  | loaded           | capturing(next attempt) | Capture  |
| capturing   | Visibility(visible) | any              | live                    | none     |
| capturing   | Captured            | matching attempt | paused                  | none     |
| capturing   | Failed              | matching attempt | unavailable             | none     |
| paused      | Visibility(visible) | any              | loading                 | none     |
| unavailable | Visibility(visible) | any              | live                    | none     |
| any         | Dispose             | any              | disposed                | none     |

Any other (state, input) pair: no change, no commands. Late captures cannot pause
a visible frame or overwrite a newer attempt. React renders the iframe in all
states except paused/disposed, and renders only a static PNG while paused.

## Invariants

visibleNeverPaused; staleCaptureQuiet; pausedOnlyAfterCapture; disposedQuiet.
Generated input sequences with shrinking test the decisions. The browser
contract checks offscreen iframe removal, PNG display, timer/network cessation,
resume, and six visible live frames responding to input within a generous budget.

## Commands

| Command | Cardinality                  | Idempotent       | Produces          |
| ------- | ---------------------------- | ---------------- | ----------------- |
| Capture | one per offscreen transition | yes with attempt | Captured / Failed |

## Call graph

```ts
IntersectionObserver(workspace) → Visibility → pure step
iframe load → Loaded → Capture
capture shell → lazy captureElement(iframe documentElement) → viewport crop PNG
  → validated snapshot → Captured → React unmounts iframe
visible again → loading → iframe reloads real code and reconnects HMR
```

## Failures and requirements

| Capability           | Failure                                           | Class          | Handling/test                                    |
| -------------------- | ------------------------------------------------- | -------------- | ------------------------------------------------ |
| IntersectionObserver | disposal                                          | domain outcome | disconnect; no late UI updates; browser contract |
| snapshot capture     | cross-origin frame, asset/export failure, timeout | domain outcome | keep live with explicit reason; core + browser   |
| viewport crop        | image decode/invalid PNG                          | domain outcome | keep live; browser pixel/image contract          |
| app resume           | fresh iframe load                                 | domain outcome | real route reloaded; inspector/HMR reinitialize  |

Capture time is bounded to five seconds; attempt fencing ignores late results.
The shell owns observers, timers and DOM APIs. The pure core has no browser IO.

## Boundary

IntersectionObserver entries become visible/hidden. Capture output must be a
bounded PNG data URL before entering the core. Only same-origin iframe documents
are captured; no cross-origin policy is bypassed. Screenshot images are memory
only, discarded when live again. No saved layouts or before/after feature (M3).

## Files and limits

Canvas core frame-lifecycle, generated property test, shell iframe snapshot/hook,
LiveFrame integration/CSS, browser responsiveness measurement and results.
No dependencies. Unloading intentionally resets ephemeral in-frame app state;
only code and current route persist. Capture failures remain live and may consume
resources. Variant comparison previews remain live until discard/pick.
