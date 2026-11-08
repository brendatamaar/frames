# Frames

Self-hosted context for coding agents. The code is the source of truth.

M2 in progress: authenticated connections, the live canvas, inspector and
Vue/React/Svelte source stamps are available. The M1 fixture accuracy gate passes; see
[spike results](spike/results.md) for measurements, choices and limitations.
Annotations, a live pending queue and MCP/CLI agent delivery are available.
See [PLAN.md](PLAN.md) for scope and [AGENTS.md](AGENTS.md) for contributor rules.

Requires Bun 1.3.14+ and Node 22+ (compatibility check).

    bun install --frozen-lockfile
    bun run check
    make check
    bun run packages/daemon/src/cli.ts version

Start fixtures with bun run --cwd examples/vue-app dev, or substitute
react-app / svelte-app. Each binds to 127.0.0.1. Stop with Ctrl+C.

After starting a development server, build Frames and proxy its origin:

    bun run build
    bun run packages/daemon/src/cli.ts proxy http://127.0.0.1:5173

Open the printed loopback URL. The proxy injects the built inspector entry and
passes HMR through. Click Inspect to enable hover highlighting and selection;
Shift-click toggles additional targets. Disabling Inspect clears the selection
and restores ordinary app clicks. The readout includes selectors, computed
styles, element bounds, source locations and bounded HTML. Unstamped or invalid
source attributes retain DOM context without guessing an ancestor's source.
Stop with Ctrl+C.
Use an HTTP(S) origin without a path or credentials. This command is development
only and refuses NODE_ENV=production. Restrictive script CSP policies remain
enforced and may block the inspector; Frames preserves those policies.

Run the browser tests with bun run e2e (builds first; uses Node and installed Edge).
Set FRAMES_BROWSER to another local Chromium executable if needed.

Enable source stamps in a Vue/React/Svelte Vite config with `frames()` from
`@frames/vite-plugin`, before the framework plugin. It stamps native template/JSX
elements during dev serving only; production builds and SSR remain unchanged.
The example Vue/React/Svelte configs already enable it. See
[source mapping](docs/source-mapping.md) for coverage and limitations.

Package names use the local @frames scope; npm availability is unverified.
Dependencies and their compatible licenses are recorded in docs/dependencies.md.

For a daemon reachable from another machine, explicitly select a bind IP and
configure `FRAMES_TOKEN` in the environment before starting it:

    bun run packages/daemon/src/cli.ts proxy https://dev.example.test --host 0.0.0.0 --port 4310

Tokens must contain 32–256 URL-safe letters, digits, underscores or hyphens.
Non-loopback binding without a token is rejected. Open `/__frames/auth` on the
daemon origin and enter the token; the browser receives an HttpOnly,
SameSite=Strict session cookie used by frames, inspector assets and HMR sockets.
API clients can send `X-Frames-Token` instead. Frames credentials are removed
before forwarding; upstream application Authorization headers/cookies survive.
Tokens are never accepted in URLs or printed. For encrypted access, use an SSH
tunnel to the daemon (browser origin stays HTTP on loopback). Direct remote HTTP
exposes the token to the network. TLS termination requires a proxy that validates
the browser Origin, rewrites it to the daemon HTTP origin, preserves Host and
marks the auth cookie Secure; Frames does not trust forwarded-protocol headers.
Changing FRAMES_TOKEN and restarting revokes old cookies. A remote upstream with a loopback-only daemon needs no Frames token;
upstream authentication remains the target application's responsibility.

Open `/__frames/canvas/` on the daemon origin for the live canvas. Add a route
and choose a 390, 768 or 1440 px viewport. Each frame loads the real app through
the daemon proxy. Drag frame headers to move frames, use Arrange to line them
up, drag the background to pan, and use the wheel or zoom controls to zoom.
Remove a frame with its header's × button. App interaction remains available
inside each frame. Layouts currently live in browser memory; saved layouts are M3.

Each canvas frame has its own Inspect toggle. Hover to see the target outline;
click to select one element, and Shift-click to add or remove elements from the
selection. The readout shows selectors, HTML, styles, geometry and source when
available. While inspecting, app clicks are blocked in that frame; disabling
Inspect clears its selection and restores app clicks. Other frames keep their
own selection and inspection mode. The inspector uses an isolated Shadow DOM.

To annotate, enable Inspect in a frame, select one or more elements, enter a
comment and choose Save annotation. Each selected element gets its own pending
record with the shared comment, cropped PNG, bounded DOM/styles, source when
available, route and viewport. SnapDOM loads only at first capture. Records and
images are written atomically under `.frames/annotations/` and `.frames/shots/`
in the directory where the daemon was started. Keep `.frames/` ignored by Git.

Degraded in-page capture uses a local native-browser fallback when FRAMES_BROWSER
points to an installed Chromium executable. It verifies the target against the
captured context and refuses mismatched state. Stateful form/media targets and
application Authorization headers require working in-page capture. Capture/save
errors preserve the comment: Retry save uses the same ID/payload, while Cancel
remaining keeps already saved targets and lets you start again.

The canvas sidebar lists pending annotations and updates when a frame saves one.
Edit a comment and choose Save comment, use ↑/↓ to reorder, or Delete annotation
to remove its record and image. Ordering persists in `.frames/queue.json`;
new pending records append to the queue. Sent/applied/resolved annotations are
protected from pending-queue edits and deletion. Disconnected canvases reconnect
and refresh their queue automatically.

Agent clients connect to the running daemon at `/__frames/mcp` (Streamable HTTP,
JSON responses). It exposes exactly `list_annotations`, `get_annotation`,
`mark_applied` and `reply`. List defaults to pending queue order; pass a status
or `all` to inspect other records. Get returns full JSON plus the cropped PNG.
Apply is idempotent and never downgrades resolved records. Reply appends a new
reply on each call: after an unknown network outcome, inspect the record before
retrying. All tool arguments reject unknown fields.

For a local stdio MCP client, configure this command, replacing the absolute
repository path and the printed daemon origin:

    bun /absolute/path/to/frames/packages/daemon/src/cli.ts mcp http://127.0.0.1:4310

Set `FRAMES_TOKEN` in the client's environment when the daemon uses a token.
The bridge connects to the existing daemon; it never opens a second annotation
writer. Tokenless local requests accept only loopback Host names, including
localhost, to prevent DNS rebinding. Native MCP clients need no Origin header;
browser requests must use the daemon origin.

Preview a pending batch as a prompt with durable local screenshot paths, or pipe
it to an explicitly chosen headless command in the current project directory:

    bun /absolute/path/to/frames/packages/daemon/src/cli.ts send http://127.0.0.1:4310
    bun /absolute/path/to/frames/packages/daemon/src/cli.ts send http://127.0.0.1:4310 -- your-agent its-headless-arguments

Frames passes the prompt on stdin and inherits the agent's output. A failed
command produces a nonzero Frames exit code. Ctrl+C releases the connection and
terminates the child process tree. Images remain in `.frames/delivery/` so prompt
paths stay usable. The command never selects or retries an agent implicitly.
Preview leaves annotations pending. Explicit headless delivery marks the batch
sent after stdin handoff, including when the agent later exits unsuccessfully.
After editing code, the agent calls `mark_applied`; review the HMR update in the
live frames and choose Resolve annotation in the Sent and completed history.
Replies appear alongside the delivered record. Only applied records can be
resolved. MCP read tools leave status unchanged; agents may apply pending records
directly. If handoff status cannot be confirmed, inspect history before retrying
the agent command. Status files are individually atomic; a filesystem error
during a batch may leave some records sent. HTTP MCP and stdio were verified with the official SDK
under Bun; process-tree cleanup was verified on Linux.

Agent variants run from the canvas's Agent variants panel. Start Frames at a clean
Git project root with `.frames/` ignored. Queue a pending annotation, enter a
candidate name, a dev-server command (for example `bun run dev -- --host 127.0.0.1
--port {port}`), and your headless agent command. Commands support quoted argv;
shell operators and environment expansion are not evaluated. PORT is also set
in the dev-server environment. Each candidate receives the pending prompt and
owns a worktree/branch, dev process, port and preview proxy. Existing root
node_modules is shared by symlink; Frames does not install packages for variants.

Compare up to four candidates side by side. A candidate becomes ready after its
agent exits successfully; its preview reloads once to show the completed result.
Pick requires an unchanged, clean original checkout and applies the selected
patch, including new files, without committing. Review/commit those changes
normally. Pick releases every candidate; Discard deletes just that candidate's
worktree and stops its processes. Agent/dev-server crashes and graceful daemon
shutdown also release owned resources. A pick conflict preserves the candidate
for recovery. Worktree paths are under `.frames/variants/`; generated branches
use `frames/v_…`. Forced OS termination/power loss cannot run Scope finalizers;
inspect those owned paths before manual recovery. Linux lifecycle behavior is
tested; other platforms are not yet verified. Variant agents are instructed to
leave original annotation status unchanged while candidates are compared.

Remote variant previews use additional authenticated daemon ports on the same
host. Forward or allow those ports as well when using a remote bind or tunnel.

Build a standalone executable with `bun run compile`; verify it with
`bun run smoke:binary`. Output is `.frames/dist/bin/frames` (`frames.exe` on
Windows). See [compiled-binary checks](docs/compiled-binary.md) for embedded
assets, native capture and platform/signing limits.

Fully offscreen route frames capture a static PNG and unload their iframe.
Returning them to view reloads the route, which resets transient in-frame app
state. Failed captures keep the app live and show a status message. See
[frame lifecycle measurements](docs/frame-performance.md) for the six-frame
responsiveness contract and limitations.
