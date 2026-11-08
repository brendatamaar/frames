# Compiled binary check

Run `bun run compile`, then `bun run smoke:binary`. The executable is written to
`.frames/dist/bin/frames` (`frames.exe` on Windows). No binary or build output is
committed. Compilation bundles dependencies and defines an embedded asset table
from the freshly built canvas, inspector and lazy screenshot script. Ordinary
source/package builds retain the existing filesystem asset Layers.

The smoke launches the executable from an empty temporary project and checks
canvas JS/CSS, lazy capture, inspector injection, persisted annotation JSON/PNG,
and MCP context/image delivery. Linux Bun 1.3.14 passed locally. The native
Chromium fallback also passed with FRAMES_BROWSER and FRAMES_NATIVE_SMOKE=1;
that optional check requires local browser libraries and an installed Chromium.
The Linux executable is approximately 96 MiB in this environment.

Playwright's optional `chromium-bidi/*` imports are excluded from compilation.
They are absent from the installed package graph and are used only by its BiDi
adapter. Frames uses Chromium CDP; its native capture was exercised from the
compiled executable. No runtime dependency installation is needed.

CI compiles/smokes on Ubuntu and macOS. The macOS job applies an ad-hoc signature
with JIT entitlements, verifies it with codesign, and runs the same executable
smoke. This checks local signing mechanics without a distribution certificate.
It has not been executed from this Linux workspace; inspect its CI result before
claiming macOS support. Windows compile/runtime remains unverified.

The entitlements follow the JavaScript engine requirements in
[Bun's signing guide](https://bun.sh/guides/runtime/codesign-macos-executable).
Signature verification follows
[Apple's code signing guidance](https://developer.apple.com/library/archive/technotes/tn2206/).
The CI development signature is not a public distribution identity. Developer ID,
hardened runtime, notarization and final release binaries remain M4 work; no
Gatekeeper bypass or removal of quarantine is part of setup.
