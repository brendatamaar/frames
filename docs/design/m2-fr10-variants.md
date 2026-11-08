# M2 FR-10 Variants — Model Functional Effect design

Profile: service

Standing M2 design approval applies. Variants are disposable isolated worktrees
from the clean project HEAD. The user supplies explicit dev-server and headless
agent commands. Each agent receives the same annotation prompt and writes only
its worktree. The canvas shows their live previews side by side. Pick copies the
selected tracked/untracked changes into the original checkout without committing.
It requires unchanged HEAD and a clean original tree, and validates the patch
before applying. Failure preserves the variant. No merge, reset or force push.

## State map

Per variant: starting { id, label }; running { id, label, origin }; ready { id,
label, origin }; failed { id, label, reason }; discarded; picked. IDs and labels
are branded values. Commands are argv arrays parsed at the shell; no shell eval.
The manager owns a Scope for each variant. A maximum of four variants bounds
resource usage. In-memory session state only; no saved layouts or sessions (M3).

## Inputs and transition table

| From                          | Input           | Guard                     | To        | Commands     |
| ----------------------------- | --------------- | ------------------------- | --------- | ------------ |
| absent                        | Create          | valid unique ID, capacity | starting  | Start        |
| starting                      | Started(origin) | resources acquired        | running   | Watch        |
| running                       | AgentExited(0)  | dev server alive          | ready     | none         |
| starting/running/ready        | Failed(reason)  | startup/child failure     | failed    | Release      |
| starting/running/ready/failed | Discard         | user request              | discarded | Release      |
| ready                         | Pick            | user request              | ready     | ApplyChanges |
| ready                         | Picked          | patch applied             | picked    | ReleaseAll   |
| any live                      | Shutdown        | daemon scope closing      | discarded | Release      |

Any other (state, input) pair: no change, no commands. Pick failure returns an
error without changing the selected ready variant. Late process events cannot
revive discarded/picked/failed variants. Resource acquisition is sequential;
releases run in reverse order, including on partial startup failure.

## Invariants

terminalIsQuiet; readyOnlyAfterSuccess; pickOnlyReady; failuresRelease;
noImplicitAgentRetries. Generated sequences with shrinking cover lifecycle
transitions. Real integration tests cover the OS resources behind those commands.

## Commands

| Command      | Cardinality                                       | Idempotent  | Produces                  |
| ------------ | ------------------------------------------------- | ----------- | ------------------------- |
| Start        | one worktree + dev process + port + proxy + agent | no          | Started / Failed          |
| Watch        | stream of child exits                             | yes with ID | AgentExited / Failed      |
| Release      | one Scope                                         | yes         | closed resources          |
| ApplyChanges | one selected patch                                | no          | Picked / explicit failure |
| ReleaseAll   | all owned Scopes                                  | yes         | closed session            |

## Call graph

```ts
canvas native WebSocket /__frames/variants → Schema + command boundary
  → manager → pure lifecycle step → interpreters
    → GitWorkspace Layer: clean HEAD, own branch/worktree, patch validation/apply
    → Port Layer: allocate ephemeral loopback port, release before spawn
    → AgentProcess Layer: cwd in worktree, explicit argv, scoped process tree
    → ProxyService: per-variant dev origin, built inspector + capture handler
    → same pending prompt and durable PNG context for each headless process
child crash / discard / daemon shutdown → Scope → process/proxy/port/worktree
```

## Failures and requirements

| Capability   | Failure                                           | Class          | Handling and contract                                              |
| ------------ | ------------------------------------------------- | -------------- | ------------------------------------------------------------------ |
| GitWorkspace | dirty/non-root repo, changed HEAD, patch conflict | domain outcome | visible error, original untouched; real temporary git repositories |
| GitWorkspace | git/fs/cleanup error                              | escape hatch   | tagged error, retain recovery information; real integration        |
| VariantPort  | bind failure                                      | escape hatch   | tagged startup error, release partial resources                    |
| AgentProcess | missing executable, startup timeout, nonzero exit | domain outcome | failed + Scope cleanup; real local processes and Layer fake        |
| ProxyService | bind failure/dev crash                            | escape hatch   | failed + Scope cleanup; real local HTTP/WS                         |
| manager      | invalid state/action                              | domain outcome | protocol error, no mutation; generated core tests                  |
| WebSocket    | close / invalid message                           | domain outcome | unsubscribe, bounded strict parser; transport contract             |

## Boundary

Effect Schemas define create/discard/pick/snapshot messages. Strict browser Origin
and existing token/loopback Host guard apply before socket upgrade. Commands are
explicit argv, with `{port}` substitution for dev-server args and PORT in the
child environment. No shell interpolation. The project root must ignore `.frames/`
and be clean before creating variants. Dependencies reuse the original ignored
node_modules by symlink when present; no package install/network request occurs.
IDs generate owned paths/branches; filesystem adapters reject symlink directories.

## Files

Daemon core lifecycle and generated properties; git/port platform Layers;
scoped variant manager/native socket; protocol and CLI/proxy wiring; canvas
variant controls/previews; real git/process/failure/browser contracts; docs/log.

## Open questions and limits

Pick applies an uncommitted patch to the original tree; user reviews/commits it.
Four concurrent variants maximum. Temporary worktree cleanup intentionally drops
discarded candidate changes. Scope guarantees cover child crashes and graceful
daemon shutdown; SIGKILL/power loss cannot execute finalizers. Linux process and
git behavior must be verified; other platforms remain unclaimed until checked.
