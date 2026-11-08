# M2 FR-1 Connect — Model Functional Effect design

Profile: service

Scope: FR-1 only. Extend `frames proxy <origin>` with `--host <IP>` and
`--port <port>`. Default host stays 127.0.0.1 and port stays OS-allocated.
Local and remote HTTP(S) upstream origins use the existing proxy contract.
No canvas, annotation store, MCP or upstream credential management in this task.

## State map

Reuse the existing command lifecycle: idle, loading { upstream }, starting
{ upstream }, serving { origin }, stopped, failed { reason }. Carry validated
connection configuration through loading/starting. Cancellation and failures
are terminal; late acquisition is released by the owning Effect Scope.

Request authorization has one stateless `ready` state. Each request is decided
independently against immutable startup configuration; no session database.

## Inputs

Existing lifecycle inputs: Start, AssetLoaded, Started, StopRequested, Failed.
Start additionally carries ConnectionConfig (validated bind, port, access mode).
Authorization input: Request { credentialMatches, sameOrigin, transport }.
Credential comparison and URL/header parsing happen in the shell. Transport is
http or websocket. Access mode is local or token { secret }; Token is a branded
nonempty value constructed at the boundary, never printed or included in errors.

## Transition table

| From                          | Input         | Guard                                          | To       | Commands                      |
| ----------------------------- | ------------- | ---------------------------------------------- | -------- | ----------------------------- |
| idle                          | Start         | valid configuration                            | loading  | LoadInspector                 |
| loading                       | AssetLoaded   | built asset available                          | starting | StartProxy with configuration |
| starting                      | Started       | scoped acquisition succeeded                   | serving  | AnnounceOrigin                |
| idle/loading/starting/serving | StopRequested | always                                         | stopped  | ReleaseScope                  |
| loading/starting/serving      | Failed        | always                                         | failed   | ReportError, ReleaseScope     |
| ready                         | Request       | local access                                   | ready    | Forward                       |
| ready                         | Request       | token matches and origin absent or same origin | ready    | Forward                       |
| ready                         | Request       | otherwise                                      | ready    | RejectUnauthorized            |

Any other (state, input) pair: no change, no commands. No retries.
Remote bootstrap is a reserved local login page: POST the configured token to
`/__frames/auth` to set an HttpOnly, SameSite=Strict, path=/ cookie. Require a
same-origin Origin header on this POST. A failed login never sets a cookie.
Authorization precedes all proxy forwarding, asset responses and WS upgrades;
only the fixed login page and its POST handler are public. Clear the reserved
auth cookie and Frames token header before forwarding to upstream HTTP/WS.
Use a dedicated `X-Frames-Token` header for API clients, preserving upstream
Authorization headers. Tokens in URLs are never accepted. For remote transport,
document TLS termination via a trusted reverse proxy; no TLS management added.

## Invariants

- `loopbackDefault`: omitted host yields 127.0.0.1.
- `remoteRequiresToken`: non-loopback binding without a token is rejected before acquisition.
- `unauthorizedNeverForwards`: failed auth cannot contact upstream, load inspector or upgrade WS.
- `credentialsStayLocal`: Frames credentials are absent from forwarded HTTP/WS and logs.
- `originIsChecked`: cross-origin authenticated browser requests/WS are rejected.
- Preserve `startOnce`, `announceAfterAcquisition`, `terminalIsQuiet` lifecycle properties.
- `releaseOnExit`: signal, failure and interruption close acquired listeners and sockets.

Generated sequence/property tests cover lifecycle invariants; request-policy
properties cover every access/credential/origin/transport combination.

## Commands

| Command                      | Cardinality                       | Idempotent | Produces                 |
| ---------------------------- | --------------------------------- | ---------- | ------------------------ |
| LoadInspector                | one                               | yes        | AssetLoaded / Failed     |
| StartProxy                   | one scoped resource               | no         | Started / Failed         |
| AnnounceOrigin / ReportError | one                               | no         | none                     |
| ReleaseScope                 | one                               | yes        | none                     |
| Forward                      | one per HTTP request or WS stream | no         | upstream HTTP/WS outcome |
| RejectUnauthorized           | one response                      | yes        | 401/403                  |

Forwarding is never retried, including POST. Auth cookie creation is an idempotent
response operation using the startup token, without additional server state.

## Call graph

```ts
// Production
CLI argv + environment
  → parseCli / parseConnectionConfig
  → existing command step and scoped interpreter
  → InspectorAssetService.live
  → ProxyService.bun.start
    → request boundary → authorization decision
      → reserved login response / auth-cookie response
      → reject response
      → sanitized request → existing HTTP/WS proxy
  → CliRuntime announcement and stop subscription → Scope cleanup

// Tests
pure lifecycle sequences and authorization combinations → core functions
same interpreter → Layer fakes for acquisition failure, interruption and stop
real local HTTP/WS fixtures → Bun adapter → auth/forwarding/cleanup contracts
browser fixture → login → framed inspector and HMR over authenticated WS
```

## Failures

| Node                | Failure                                                                | Class          | Handling                                      |
| ------------------- | ---------------------------------------------------------------------- | -------------- | --------------------------------------------- |
| CLI/config boundary | invalid URL, host, port, empty/missing required token, production mode | domain outcome | actionable error, exit 1, no listener         |
| auth boundary       | malformed/missing credential or foreign Origin                         | domain outcome | 401/403 before contacting upstream            |
| asset loader        | absent/unreadable build                                                | escape hatch   | existing build instruction and scoped failure |
| listener            | address unavailable or bind denied                                     | escape hatch   | tagged ProxyStartError, exit 1 and cleanup    |
| upstream            | network failure/timeout                                                | escape hatch   | existing 502/WS close behavior, no retries    |
| stop subscription   | signal/interruption                                                    | domain outcome | scoped cleanup                                |
| interpreter         | impossible command mismatch                                            | die            | surface defect                                |

## Requirements

| Capability            | Live                           | Test                               | Contract                                                                                                                     |
| --------------------- | ------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| ProxyService          | Bun adapter                    | Layer fake + real loopback fixture | default bind, explicit bind, auth failure before forwarding, successful HTTP/WS, cookie/header sanitization, failure/cleanup |
| InspectorAssetService | fixed built file               | existing Layer fake                | load/missing/read failure                                                                                                    |
| CliRuntime            | process output/signals         | existing Layer fake + subprocess   | secret-free output, usage, startup/stop                                                                                      |
| Credential comparison | shell constant-time comparison | deterministic cases                | equal/unequal/empty/length mismatch; never log values                                                                        |

All verification uses local fixtures; remote-origin coverage means a separate
HTTP server, without contacting external hosts. No dependencies proposed.
Check docs/effect-idioms.md and installed types before using new Effect APIs.

## Boundary

| Source                     | Parser               | Produces                   | Rejects                                                          |
| -------------------------- | -------------------- | -------------------------- | ---------------------------------------------------------------- |
| argv                       | extended CLI parser  | ConnectionConfig           | duplicates, missing values, invalid IP/port, unknown options     |
| environment FRAMES_TOKEN   | token constructor    | local or token access mode | invalid/empty token for non-loopback binding                     |
| upstream argument          | existing parseOrigin | Origin                     | credentials, non-HTTP(S), path/query/fragment                    |
| HTTP/WS headers            | request/auth parser  | authorization facts        | malformed credentials, foreign browser Origin                    |
| auth form                  | bounded form parser  | candidate credential       | wrong method/content type, oversized body, absent/foreign Origin |
| assets/acquisition/signals | existing adapters    | lifecycle inputs           | existing tagged failure handling                                 |

Boundary tests cover valid round trips, accepted-implies-valid and every rejection.
Use only literal IP bind addresses initially; avoid DNS-based loopback assumptions.

## Files

- Extend daemon core/proxy-command.ts configuration and existing lifecycle tests.
- Add core/connection-policy.ts for validated connection shapes and auth decisions.
- Add shell/connection-boundary.ts and tests for config and auth parsing.
- Extend shell/cli-boundary.ts, cli.ts, proxy-command.ts, proxy-service.ts and bun-proxy.ts.
- Extend real HTTP/WS tests and add authenticated browser integration coverage.
- Update README usage and PLAN.md checkbox/log only after make check passes.
- Run plugin purity scan on changed core files; make check before task commit.

## Open questions

Approval requested before implementation:
1. Interpret “remote access requires a token” as access to a non-loopback daemon
   listener. A remote upstream reached by a loopback daemon does not itself
   require a Frames token. Upstream provider authentication remains passthrough.
2. Approve the proposed CLI flags, FRAMES_TOKEN configuration and browser cookie
   bootstrap. This establishes the authentication boundary later M2 tasks reuse.

The M2 gate requires two weeks of actual daily personal use. Automated tests
cannot establish this gate; record usage evidence after implementation is ready.

## Approval and implementation notes

Approved by the user on 2026-11-08, with standing approval for subsequent
Functional Effect designs in M2. Token constructors enforce 32–256 URL-safe
characters. Request transport shares the same HTTP/WS authorization policy.
The login response uses Referrer-Policy: same-origin so browser form POSTs retain
the Origin required by the boundary. Remote encryption can use an SSH tunnel;
TLS proxy origin rewriting and Secure cookies require explicit proxy setup.
