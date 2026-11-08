# M2 FR-7 Deliver — Model Functional Effect design

Profile: service

Approved under standing M2 design approval. Expose exactly four MCP tools and an
agent-agnostic prompt/headless CLI. The running proxy daemon remains the sole
annotation writer; stdio MCP and send clients connect to its HTTP endpoint.

## State map

Agent policy: ready { annotations, order }. List/get return existing context;
mark_applied updates only status, and reply appends a validated reply.

Delivery: idle; loading; preparing { annotations }; ready { prompt }; running;
complete; failed { reason }; stopped. The shell supplies fetched records and PNG
artifacts, clock/reply IDs, process outcomes and stop events. Preview emits the
prompt without spawning an agent. An explicit command after `--` enables spawn.

## Inputs

Agent: List { status }, Get { id }, Apply { id }, Reply { id, reply }.
Delivery: Start { mode }, Loaded { annotations }, Prepared { prompt },
AgentStarted, AgentExited { code }, Failed { reason }, StopRequested.
MCP inputs and canonical tool results are Effect Schemas in protocol/schema.

## Transition table

| State              | Input         | Guard                  | Next      | Commands                   |
| ------------------ | ------------- | ---------------------- | --------- | -------------------------- |
| agent ready        | List          | valid filter           | unchanged | ReturnMany                 |
| agent ready        | Get           | existing ID            | unchanged | ReturnOne with PNG         |
| agent ready        | Apply         | pending/sent           | unchanged | WriteAnnotation(applied)   |
| agent ready        | Apply         | applied/resolved       | unchanged | ReturnOne (no downgrade)   |
| agent ready        | Reply         | existing ID            | unchanged | WriteAnnotation with reply |
| agent ready        | unknown ID    | always                 | unchanged | Reject                     |
| delivery idle      | Start         | explicit daemon origin | loading   | LoadBatch                  |
| delivery loading   | Loaded        | nonempty               | preparing | PreparePromptAndImages     |
| delivery loading   | Loaded        | empty                  | complete  | PrintEmpty                 |
| delivery preparing | Prepared      | preview                | complete  | PrintPrompt                |
| delivery preparing | Prepared      | explicit agent command | ready     | StartAgent                 |
| delivery ready     | AgentStarted  | acquired process       | running   | none                       |
| delivery running   | AgentExited   | code=0                 | complete  | none                       |
| delivery running   | AgentExited   | code!=0                | failed    | ReportError                |
| delivery active    | Failed        | always                 | failed    | ReportError                |
| delivery active    | StopRequested | always                 | stopped   | ReleaseScope               |

Any other (state, input) pair: no change, no commands. No automatic mutation or
process retries. Terminal states ignore late events. FR-8 owns sent/resolved
integration; FR-7 implements mark_applied because it is one of the required tools.

## Invariants

- stableTools: exactly list_annotations, get_annotation, mark_applied, reply.
- preserveContext: apply changes only status; reply changes only replies.
- noDowngrade: apply cannot move applied/resolved back to an earlier phase.
- previewNeverSpawns: preview mode cannot emit StartAgent.
- startOnce: at most one process acquisition per delivery.
- terminalIsQuiet: no commands after complete/failed/stopped.
- singleWriter: stdio/send never open another local annotation store.
- secretFreePrompt: credentials are transport headers, never prompt/argv content.

## Commands

| Command                  | Cardinality      | Idempotent                     | Produces                        |
| ------------------------ | ---------------- | ------------------------------ | ------------------------------- |
| ReturnMany/ReturnOne     | one              | yes                            | MCP result                      |
| WriteAnnotation(applied) | one              | yes with ID                    | updated annotation              |
| WriteAnnotation(reply)   | one              | no, new reply ID per user call | updated annotation              |
| LoadBatch                | one              | yes                            | Loaded/Failed                   |
| PreparePromptAndImages   | one batch        | yes with annotation IDs        | Prepared/Failed                 |
| PrintPrompt/PrintEmpty   | one              | no                             | none                            |
| StartAgent               | one scoped child | no                             | AgentStarted/AgentExited/Failed |
| ReportError              | one              | no                             | none                            |
| ReleaseScope             | one              | yes                            | none                            |

No automatic retry of reply or agent execution. Callers can inspect current
replies after an unknown network outcome. Durable delivery images under local
`.frames/delivery/` are artifacts for prompt consumers, not temporary process
resources. Child processes, SDK transports, HTTP requests and listeners use Scopes.

## Call graph

```ts
// Production
frames proxy <origin>
  → Effect HTTP router for reserved HTTP endpoints on the Bun platform listener
  → auth/origin gate → /__frames/mcp → official SDK Web Standard HTTP transport
  → canonical tool input boundary → AgentStore → pure agent policy
  → shared serialized filesystem interpreter → tool JSON and optional PNG content
frames mcp <daemon-origin>
  → RemoteAgentGateway (official SDK HTTP client)
  → scoped SDK stdio server exposing the same four tools → caller's coding agent
frames send <daemon-origin> [-- command args...]
  → delivery step → RemoteAgentGateway → pending records and PNGs
  → local delivery artifact layer → pure prompt formatter
  → stdout preview OR scoped process layer (stdin prompt, inherited output)

// Tests
generated agent/delivery inputs → pure policy and transition invariants
AgentStore contract → real project files and Layer fake
SDK Client + InMemoryTransport → tool names/input/result contracts
real HTTP + stdio subprocess → official SDK clients under Bun
CLI send → local dummy agent → exact stdin/exit/cancellation contracts
```

## Failures

| Node             | Failure                                 | Class          | Handling                                        |
| ---------------- | --------------------------------------- | -------------- | ----------------------------------------------- |
| CLI/MCP boundary | invalid command, URL, tool input or ID  | domain outcome | usage/tool error, no mutation                   |
| agent policy     | absent annotation                       | domain outcome | Reject/tool error                               |
| daemon gateway   | unavailable/unauthorized/invalid result | escape hatch   | tagged gateway error; no hidden retry           |
| store            | filesystem/corrupt data                 | escape hatch   | existing StoreError; preserve committed records |
| prompt artifacts | unsafe path/unwritable directory        | escape hatch   | fail before agent spawn                         |
| process          | missing executable/nonzero exit         | domain outcome | failed state, nonzero CLI exit, scoped cleanup  |
| signal/stdin EOF | cancellation/stdio close                | domain outcome | scope finalization; no orphan transport/process |
| interpreter      | impossible command/state                | die            | surface defect                                  |

## Requirements

| Capability         | Live                                        | Test                                | Contract                                                                |
| ------------------ | ------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------- |
| AgentStore         | existing shared filesystem layer/semaphore  | Layer fake + real project           | ordered list/get, apply, reply, absent ID, notifications and IO failure |
| RemoteAgentGateway | SDK HTTP client over token header           | Layer fake + real daemon            | tool calls, auth failure, invalid result, close cleanup                 |
| MCP transports     | SDK Web Standard HTTP and stdio             | SDK in-memory + real subprocess     | initialization, exactly four tools, typed results, close                |
| DeliveryArtifacts  | node fs layer rooted at caller project      | real temporary project + Layer fake | PNG paths, safe dirs, atomic files, failures                            |
| AgentProcess       | Bun platform layer with explicit argv/stdin | real dummy process                  | stdin, nonzero exit, spawn error, signal cleanup                        |
| CLI runtime        | existing output/signal service              | existing Layer fake                 | preview output, errors and stop subscriptions                           |

SDK 1.32.2 is MIT. Its 92-package runtime dependency graph was inspected: 82 MIT,
7 ISC, 2 BSD-3-Clause and 1 BSD-2-Clause; no unresolved licenses. Low-level SDK
Server handlers preserve canonical Effect JSON Schemas without duplicating tool
inputs in Zod. Verify SDK/Effect APIs from installed definitions before use.

## Boundary

| Source                   | Parser                                     | Produces          | Rejects                                                   |
| ------------------------ | ------------------------------------------ | ----------------- | --------------------------------------------------------- |
| MCP JSON arguments       | protocol Effect Schemas                    | agent operations  | unknown fields, invalid IDs/filter/comment                |
| SDK tool result          | protocol result Schema + PNG parser        | batch/context     | malformed results, errors, invalid PNG                    |
| CLI argv                 | extended parser                            | mcp/send command  | malformed origin, missing command after --, unknown flags |
| env FRAMES_TOKEN         | existing token parser                      | header credential | malformed value; never printed                            |
| process outcomes/signals | platform adapter                           | lifecycle inputs  | unexpected failures translated to tagged errors           |
| delivery paths           | generated validated ID path + lstat checks | PNG artifact      | symlinks/path escape/unsafe names                         |

## Files

Protocol MCP inputs/results; daemon core agent policy, delivery lifecycle/prompt;
AgentStore capability and shared filesystem methods; SDK server/gateway adapters;
Effect reserved HTTP router, stdio/send interpreters, process/artifact Layers;
CLI/proxy wiring and real contracts. Docs, dependency notes and PLAN task log.

## Open questions and limits

Use `frames mcp <daemon-origin>` and `frames send <daemon-origin>` to select the
running project explicitly. No hidden second writer or daemon discovery file.
The CLI never runs an agent without an explicit command. Preview produces durable
local image artifacts so its printed paths remain usable after the command exits.
Status-loop handoff/resolution remains FR-8. No additional MCP tool names.
