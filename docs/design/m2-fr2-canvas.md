# M2 FR-2 Canvas — Model Functional Effect design

Profile: service

Approved under the user's 2026-11-08 standing approval. Scope: FR-2 only.

## State map

One active canvas state: `ready { frames, camera }`. An empty frames array is the
empty state. Each frame has a branded ID, validated relative route, preset width,
height and position. Camera has finite x/y and bounded zoom. Persistence belongs
to M3; this task keeps the layout in memory for the browser session only.

## Inputs

Add { id, route, width }, Remove { id }, Move { id, x, y }, Arrange,
Pan { dx, dy }, Zoom { factor, x, y }, ResetCamera. IDs come from the shell.
Widths are 390, 768, 1440; default height 900. Pointer and form parsing is shell IO.

## Transition table

| State | Input       | Guard                             | Next                               | Commands |
| ----- | ----------- | --------------------------------- | ---------------------------------- | -------- |
| ready | Add         | new valid id/route/width          | append frame at next grid position | none     |
| ready | Remove      | existing id                       | remove frame                       | none     |
| ready | Move        | existing id, finite coordinates   | update position                    | none     |
| ready | Arrange     | always                            | place frames in a horizontal row   | none     |
| ready | Pan         | finite deltas                     | update camera offset               | none     |
| ready | Zoom        | finite positive factor and anchor | clamp zoom, preserve anchor        | none     |
| ready | ResetCamera | always                            | x=0,y=0,zoom=1                     | none     |

Any other (state, input) pair: no change, no commands.
Iframe loading is browser-managed shell IO. No asynchronous domain commands.

## Invariants

- uniqueFrames: frame IDs remain unique through random sequences.
- finiteGeometry: camera/frame positions stay finite; zoom remains 0.1–2.
- presetWidths: every width belongs to the three approved presets.
- anchorStable: zoom preserves the world point under the pointer.
- unknownRemovalQuiet: removing an unknown ID does not affect frames.
- routeIsolation: frame routes stay on the daemon origin and outside reserved paths.

## Commands

No domain effect commands. Browser iframe navigation occurs when React renders
state. Navigation is a resource stream, released by unmounting a removed iframe.
Daemon canvas asset acquisition is one idempotent read at process startup, with
one immutable asset map passed into ProxyService; not a new lifecycle state.

## Call graph

```ts
// Production
frames proxy <origin>
  → existing lifecycle → CanvasAssetService.live → fixed canvas build directory
  → ProxyService.start → auth gate → reserved /__frames/canvas/ assets
browser loads canvas
  → React shell → form/pointer boundary → Zustand dispatch → core step
  → render transformed workspace → iframe route on daemon origin → existing proxy
  → use-gesture pointer/wheel adapter → pure camera/frame transitions

// Tests
generated canvas inputs → step/run properties with shrinking
asset service contract → Layer fake and local build fixture
built CLI → Playwright canvas interactions → real local upstream + inspector
```

## Failures

| Node             | Failure                       | Class          | Handling                                                                   |
| ---------------- | ----------------------------- | -------------- | -------------------------------------------------------------------------- |
| form boundary    | invalid route/preset          | domain outcome | inline validation; keep current layout                                     |
| pointer boundary | nonfinite data                | domain outcome | ignore input                                                               |
| asset loader     | missing build/unreadable file | escape hatch   | tagged error, actionable build instruction, startup fails before listening |
| asset route      | unknown file/traversal        | domain outcome | 404; serve only preloaded allowlist                                        |
| iframe           | upstream error                | escape hatch   | retain existing proxy 502 behavior                                         |
| shell            | broken transition invariant   | die            | surface defect                                                             |

## Requirements

| Capability         | Live                           | Test                              | Contract                                                                       |
| ------------------ | ------------------------------ | --------------------------------- | ------------------------------------------------------------------------------ |
| CanvasAssetService | node fs behind Effect Layer    | Layer fake and filesystem fixture | index and immutable JS/CSS assets, missing/empty build, traversal denial       |
| ProxyService       | existing Bun adapter           | existing fake and real fixture    | authenticated canvas route; iframe paths remain upstream; asset MIME/404/HEAD  |
| Browser gestures   | use-gesture + React adapter    | Playwright                        | background pan, anchored wheel zoom, header drag, iframe app remains clickable |
| ID source          | browser crypto.getRandomValues | fixed IDs in property tests       | unique IDs; duplicate core additions ignored                                   |

No new Effect APIs assumed; verify against installed definitions. New dependencies:
Zustand, use-gesture, Tailwind and its Vite adapter; verify MIT licenses first.

## Boundary

| Source        | Parser                 | Produces            | Rejects                                                                                       |
| ------------- | ---------------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| route form    | parseRoute             | relative Route      | non-/ paths, protocol-relative URL, reserved /__frames prefix, backslashes/control characters |
| width form    | parseWidth             | PresetWidth         | any value outside 390/768/1440                                                                |
| pointer/wheel | finite numeric adapter | camera/frame inputs | NaN/infinities/overflow                                                                       |
| built files   | fixed directory loader | asset map           | absent index, empty build, symlinks/outside directory, unapproved extension                   |
| HTTP path     | exact map lookup       | static Response     | any non-allowlisted path                                                                      |

Boundary tests cover round trips, accepted-implies-valid and each rejection.

## Files

- canvas/src/core/canvas.ts: types, smart constructors, step/run.
- canvas/src/shell/canvas.test.ts: generated invariants and boundary contracts.
- canvas/src/shell/store.ts and app.tsx: Zustand dispatch and React/gesture shell.
- canvas/src/main.tsx, styles.css, vite.config.ts: entry and styling/build config.
- daemon/src/shell/canvas-asset.ts and tests; proxy-service/bun-proxy/CLI wiring.
- Browser integration tests under spike/playwright/canvas.pw.ts.
- README and PLAN task checkbox/log after make check passes, then task commit.

## Open questions

None requiring a stop under standing approval. Use a reserved canvas URL
`/__frames/canvas/`; upstream routes keep their original paths and same origin.
Frames can be dragged by their headers, while background drag pans the canvas.
Mouse wheel zooms around its pointer; buttons provide keyboard alternatives.

## Implementation notes

The CLI loads the immutable asset map before starting the existing scoped proxy
lifecycle. Asset loading owns no persistent resources; failures return before a
listener is acquired. Header dragging and background panning use separate gesture
surfaces so their click-capture handlers cannot suppress frame Remove buttons.
Browser ID generation uses getRandomValues, also available in non-secure contexts.
