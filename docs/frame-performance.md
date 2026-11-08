# Frame lifecycle and performance

Frames observes each route frame against the visible canvas workspace. A fully
offscreen frame captures a PNG through the existing lazy screenshot asset,
then unloads its iframe and displays that static image. Returning it to view
reloads the app route and reconnects its inspector/HMR. This deliberately resets
transient app state (for example in-memory counters or unsaved form input).
Snapshots remain in browser memory and are not saved layouts or before/after
annotation records.

A failed or timed-out snapshot keeps the iframe live and shows a status message.
Cross-origin documents and unsupported capture content can therefore continue
consuming resources. No cross-origin restriction is bypassed. Returning to view
and leaving again permits another capture attempt. Variant comparison previews
stay live until pick/discard.

The browser contract runs six visible 390 × 900 px frames at reduced canvas zoom,
with periodic network pulses and real button interactions. It checks input
latency, exact snapshot pixels, iframe removal, stopped pulses, reload/resumed
pulses and a separate forced capture failure. Local Chromium/Linux measurements
are in [the recorded result](../spike/m2-frame-performance.json). These are simple
fixture measurements, not a benchmark of arbitrary production-size apps. The
contract allows 1.5 seconds per interaction and six seconds for all six; actual
local results are much lower. Run the frame-performance Playwright test to
measure the current environment.
