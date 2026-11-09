# MCP and headless agent setup

Start the Frames daemon from the target project first. Examples use a fixed
loopback port (`frames proxy http://127.0.0.1:5173 --port 4310`) and an absolute
compiled executable path. The bridge connects to that running daemon, which
remains the sole annotation writer. Replace paths/ports to match your setup.

## Claude Code

From the app directory, register a local stdio server:

```sh
claude mcp add --transport stdio frames -- /absolute/path/to/frames/.frames/dist/bin/frames mcp http://127.0.0.1:4310
```

Restart the session if needed and use `/mcp` to inspect the connection. For a
token-protected daemon, set FRAMES_TOKEN before launching Claude and configure
its stdio environment through `.mcp.json` (merge with existing entries):

```json
{
  "mcpServers": {
    "frames": {
      "type": "stdio",
      "command": "/absolute/path/to/frames/.frames/dist/bin/frames",
      "args": ["mcp", "http://127.0.0.1:4310"],
      "env": { "FRAMES_TOKEN": "${FRAMES_TOKEN}" }
    }
  }
}
```

HTTP is also supported. Use `type: "http"`, the URL
`http://127.0.0.1:4310/__frames/mcp`, and, when needed,
`"headers": { "X-Frames-Token": "${FRAMES_TOKEN}" }`. Store a variable reference,
not the secret. These registration and expansion patterns follow the
[Claude Code MCP documentation](https://code.claude.com/docs/en/mcp) and installed
CLI help checked during M2 documentation work.

## Codex

Register stdio with:

```sh
codex mcp add frames -- /absolute/path/to/frames/.frames/dist/bin/frames mcp http://127.0.0.1:4310
codex mcp list
```

For token forwarding, merge this into the user or project Codex config and start
Codex with FRAMES_TOKEN set:

```toml
[mcp_servers.frames]
command = "/absolute/path/to/frames/.frames/dist/bin/frames"
args = ["mcp", "http://127.0.0.1:4310"]
env_vars = ["FRAMES_TOKEN"]
```

For HTTP, use this alternative entry:

```toml
[mcp_servers.frames]
url = "http://127.0.0.1:4310/__frames/mcp"
env_http_headers = { "X-Frames-Token" = "FRAMES_TOKEN" }
```

Omit credential fields for a tokenless local daemon. Frames uses a custom header;
Codex's bearer-token option sends Authorization and does not match this boundary.
These fields follow the [official OpenAI MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

## Use the tools

Ask the agent to list pending annotations, get each selected record (including
its PNG), edit the real code, reply with the outcome and mark it applied. Review
the live HMR update and Resolve annotation in the canvas. Source location is
optional; selectors, HTML/styles and screenshots remain available.

| Tool             | Input                                       | Behavior                                                        |
| ---------------- | ------------------------------------------- | --------------------------------------------------------------- |
| list_annotations | `{}` or `{ "status": "pending" }`           | Pending queue order; also accepts sent/applied/resolved/all     |
| get_annotation   | `{ "id": "ann_<32 lowercase hex digits>" }` | Full JSON context and PNG image content                         |
| mark_applied     | `{ "id": "…" }`                             | Pending/sent → applied; repeated calls never downgrade resolved |
| reply            | `{ "id": "…", "comment": "…" }`             | Append a reply at any status                                    |

Unknown fields, malformed IDs and blank/oversized replies are rejected. Reply is
not automatically retried: after an unknown outcome, get the record and inspect
its replies before repeating it. List/get are read-only. No MCP OAuth login is
needed; token authentication uses the header or stdio environment.

## Headless delivery

Frames can preview a batch or feed its prompt through stdin:

```sh
frames send http://127.0.0.1:4310
frames send http://127.0.0.1:4310 -- claude -p
frames send http://127.0.0.1:4310 -- codex exec --sandbox workspace-write -
```

Run from the intended app directory with your normal agent authentication and
permissions configured. The Codex `-` sentinel uses stdin as its full prompt;
see [official non-interactive documentation](https://learn.chatgpt.com/docs/non-interactive-mode).
Claude's print-mode flag was checked in installed CLI help. These examples were
not run against paid agents; actual transport/stdin/exit/cleanup contracts use
local dummy processes and official SDK clients. Frames adds no permission bypass.

Prompt PNG paths are durable local `.frames/delivery/` artifacts. Sending to a
remote daemon copies its PNGs into the local caller project for the headless
agent. To read screenshots in a sandbox, place the caller project where the
agent can read those paths. Variant commands run inside their own worktrees;
avoid asking the agent to create another worktree or to mark the original queue
applied while comparing candidates.

## Troubleshooting

- Start the daemon first and use its actual origin, not the Vite origin or canvas
  path. Choose a fixed port to keep client configuration stable.
- A 401 means missing/invalid credentials. A 403 can mean foreign Origin or a
  tokenless non-loopback Host. Do not use a bearer token or put secrets in URLs.
- The stdio process writes protocol messages to stdout; errors go to stderr.
  Use the executable's absolute path and check client environment forwarding.
- HTTP supports Streamable HTTP JSON responses at `/__frames/mcp`, not legacy
  SSE. Native clients may omit Origin; browsers must use the daemon origin.
- Remote URLs need the transport protections in the README. An SSH tunnel also
  needs additional preview ports forwarded if variants are used.
