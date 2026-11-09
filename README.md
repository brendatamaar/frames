# Frames

Self-hosted context for coding agents. Inspect a running web app, comment on an
element, and send its screenshot, DOM/styles and source location to an agent.
The agent edits real code; Vite HMR updates the live frames. Code is the source
of truth. Frames has no separate design file or free-form visual editor.

M2 implementation is available for Vue 3, React and Svelte. The milestone gate
still requires two weeks of daily personal use. See [PLAN.md](PLAN.md) for scope
and evidence, and [AGENTS.md](AGENTS.md) for contributor instructions. Packages
are private workspaces; npm names and public release binaries are not published.

## Quickstart from this checkout

Requires Bun 1.3.14+ and Node 22+ for the build/test toolchain, plus an existing
Vite app with its dependencies installed.

```sh
cd /absolute/path/to/frames
bun install --frozen-lockfile
bun run compile
```

In your app, add `.frames/` to `.gitignore`. To enable source locations, install
the local built plugin:

```sh
cd /absolute/path/to/your-app
bun add -d /absolute/path/to/frames/packages/vite-plugin
```

Put the default `frames()` plugin before your framework plugin. For React:

```ts
import frames from "@frames/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [frames(), react()] });
```

Use the same ordering with Vue or Svelte. Stamps are dev-only and absent from
production/SSR output. Without stamps, inspection and annotation retain DOM
context. [Source mapping](docs/source-mapping.md) describes exact coverage.

Start your app's Vite dev server, then in another terminal at the app directory:

```sh
/absolute/path/to/frames/.frames/dist/bin/frames proxy http://127.0.0.1:5173 --port 4310
```

Use the actual Vite port. Open **http://127.0.0.1:4310/__frames/canvas/**.
Add a route and a 390, 768 or 1440 px frame. Drag headers to arrange frames,
drag the background to pan, and use wheel/zoom controls to zoom. Layouts remain
in memory; saved layouts are M3. Stop the daemon with Ctrl+C.

Enable Inspect inside a frame, hover/click an element, or Shift-click to select
several. Enter a comment and Save annotation. Each target gets its own cropped
PNG, selector, bounded HTML/styles, route/viewport and source when available.
The pending sidebar supports edits, deletion and persisted ordering. Agent
replies and sent/applied/resolved records appear under Sent and completed.

The local setup smoke took 8.24 seconds with installed dependencies, including
the Frames build/compile and app/daemon startup. Network downloads and manual
typing were excluded. See [setup procedure and measurement](docs/setup-check.md).

## Deliver to an agent

[MCP setup for Claude Code and Codex](docs/mcp-setup.md) includes stdio, HTTP,
token configuration and headless commands. The four tools are `list_annotations`,
`get_annotation`, `mark_applied` and `reply`.

Preview a pending batch, or pipe it to an explicit headless command from the app
directory (substitute your compiled executable path):

```sh
frames send http://127.0.0.1:4310
frames send http://127.0.0.1:4310 -- your-agent its-headless-arguments
```

Here and below, `frames` means the compiled executable, available through its
absolute path or your PATH. Preview leaves records pending and writes durable
local PNG paths under `.frames/delivery/`. Headless delivery passes the prompt
on stdin and marks the batch sent after handoff. It stays sent even if the
command later fails. Frames reports nonzero exits and releases process trees;
it never selects or retries an agent implicitly. After edits, the agent calls
mark_applied. Review the HMR result, then choose Resolve annotation. MCP read
tools remain read-only; an MCP agent can apply a pending record directly.

## Variants

Start Frames at a clean Git project root with `.frames/` ignored. Queue a pending
annotation and use Agent variants to enter a candidate name, dev-server command
and headless agent command. For example, a Vite dev command is
`bun run dev -- --host 127.0.0.1 --port {port}`. Commands support quoted arguments,
without shell evaluation; PORT is also supplied. No package install runs inside
variants; the original node_modules is shared by symlink when available.

Compare up to four live candidates side by side. Pick applies a ready candidate's
tracked and new-file changes to the unchanged, clean original checkout, without
committing. Review/commit normally. A conflict preserves the candidate. Pick
releases all candidates; Discard deletes just one. Agent/dev crashes and graceful
daemon shutdown also release processes, ports and worktrees. Forced OS termination
cannot run finalizers; recovery paths are under `.frames/variants/`, with branches
named `frames/v_…`. Linux cleanup is tested; other platforms remain unverified.
Remote previews need their additional authenticated ports reachable.

## Local and remote access

The default listener is `127.0.0.1`, with an ephemeral port unless selected.
Use an HTTP(S) upstream origin without a path or credentials. `frames proxy`
refuses NODE_ENV=production. A remote upstream alone requires no Frames token.
For a daemon reachable from another machine, set FRAMES_TOKEN in its environment
and explicitly select a bind IP:

```sh
frames proxy https://dev.example.test --host 0.0.0.0 --port 4310
```

Tokens must contain 32–256 URL-safe letters, digits, underscores or hyphens.
Non-loopback binds require a token. Open `/__frames/auth` and enter it for an
HttpOnly, SameSite=Strict browser cookie. Native clients use `X-Frames-Token`;
tokens are never accepted in URLs or printed. Frames credentials are stripped
before forwarding; application cookies/Authorization survive. Tokenless local
requests accept only loopback Host names to block DNS rebinding.

Direct remote HTTP exposes the token. An SSH tunnel keeps the browser's HTTP
origin on loopback while encrypting the connection. TLS termination needs a proxy
that validates/re-writes Origin to the daemon HTTP origin, preserves Host and
marks the auth cookie Secure. Frames does not trust forwarded-protocol headers.
Changing the token and restarting revokes existing browser cookies.

## Limits and verification

Captures load SnapDOM lazily. Records/images live under `.frames/annotations/`
and `.frames/shots/` in the daemon's working directory; queue order lives in
`.frames/queue.json`. One daemon owns each project's writes. Retries reuse the
annotation ID/payload; conflicts never overwrite a different record. Individual
status files are atomic, but an IO error can leave a batch partially sent; inspect
history before rerunning an agent after an unknown handoff outcome.

Degraded capture can use an installed Chromium executable through FRAMES_BROWSER.
Native fallback refuses mismatched/stateful targets and application Authorization
headers. Restrictive script CSP remains enforced and can block injection. See
[spike results](spike/results.md) for proxy/source/capture limits.

Fully offscreen route frames capture a snapshot and unload their iframe; returning
them to view reloads the app and resets transient state. Failed captures and
variant previews remain live. See [six-frame measurements](docs/frame-performance.md).

```sh
make check                 # typecheck, Biome, unit tests, builds, inspector size
bun run e2e                # Playwright through Node; set FRAMES_BROWSER
bun run smoke:setup
bun run compile
bun run smoke:binary
```

Linux standalone serving, MCP and native capture were tested. macOS signing CI
is configured but not executed locally; Windows runtime is unverified. See
[compiled binary/signing](docs/compiled-binary.md) and
[dependency licenses](docs/dependencies.md). Public release, final signing and
notarization are M4 work. [Daily-use gate](docs/daily-use.md) records the evidence
still needed before M3.
