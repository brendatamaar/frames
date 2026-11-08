import { randomBytes } from "node:crypto";
import { VariantRequest } from "@frames/protocol/schema";
import type { VariantResponse } from "@frames/protocol/types";
import { Effect, Exit, Schema, Scope } from "effect";
import { formatPrompt, type Prompt } from "../core/delivery";
import {
  type Input,
  label,
  type State,
  step,
  type VariantId,
  variantId,
} from "../core/variant";
import { AgentProcess } from "./agent-process";
import { AgentStore } from "./agent-store";
import { annotationId } from "./annotation-boundary";
import { DeliveryArtifacts } from "./delivery-artifacts";
import { GitWorkspace, type Workspace, WorkspaceError } from "./git-workspace";
import type { ProxyOptions } from "./proxy-service";
import { ProxyService } from "./proxy-service";
import type { QueueConnection } from "./queue-socket";
import { VariantPort } from "./variant-port";
import { VariantReadiness, VariantReadyError } from "./variant-readiness";
export interface VariantEndpoint {
  readonly connect: (send: (message: string) => void) => QueueConnection;
}
interface Owned {
  state: State;
  readonly scope: Scope.Closeable;
  workspace?: Workspace;
}
export const variantManager = (
  options: Omit<
    ProxyOptions,
    "upstream" | "port" | "variants" | "queue" | "mcpHandler"
  >,
) =>
  Effect.gen(function* () {
    const git = yield* GitWorkspace,
      ports = yield* VariantPort,
      processes = yield* AgentProcess,
      proxy = yield* ProxyService,
      readiness = yield* VariantReadiness,
      store = yield* AgentStore,
      artifacts = yield* DeliveryArtifacts;
    const records = new Map<VariantId, Owned>(),
      listeners = new Set<(message: string) => void>();
    const controller = new AbortController();
    let closing = false,
      actions = Promise.resolve();
    const monitors = new Set<Promise<void>>();
    const snapshot = () =>
      JSON.stringify({
        tag: "variants/snapshot",
        variants: [...records.values()]
          .map((record) => record.state)
          .filter(
            (
              state,
            ): state is Exclude<
              State,
              { readonly tag: "discarded" | "picked" }
            > => state.tag !== "discarded" && state.tag !== "picked",
          ),
      } satisfies VariantResponse);
    const publish = () => {
      const message = snapshot();
      for (const listener of listeners) listener(message);
    };
    const close = async (record: Owned) => {
      await Effect.runPromise(Scope.close(record.scope, Exit.void));
    };
    const dispatch = async (record: Owned, input: Input) => {
      const [next, commands] = step(record.state, input);
      record.state = next;
      publish();
      for (const command of commands) {
        if (command.tag === "Release") await close(record);
        if (command.tag === "ReleaseAll") {
          for (const other of records.values()) {
            if (other !== record)
              other.state = step(other.state, { tag: "Discard" })[0];
            await close(other);
          }
          publish();
        }
        if (command.tag === "ApplyChanges") {
          if (!record.workspace)
            throw new Error("Variant workspace unavailable");
          await Effect.runPromise(git.pick(record.workspace));
          await dispatch(record, { tag: "Picked" });
        }
      }
    };
    const create = async (
      request: Extract<typeof VariantRequest.Type, { tag: "variant/create" }>,
    ) => {
      if (
        [...records.values()].filter(
          (record) =>
            !["failed", "discarded", "picked"].includes(record.state.tag),
        ).length >= 4
      )
        throw new Error("Discard a variant before creating more than four");
      const id = variantId(`v_${randomBytes(8).toString("hex")}`),
        scope = await Effect.runPromise(Scope.make());
      const record: Owned = {
        state: { tag: "starting", id, label: label(request.label) },
        scope,
      };
      if (records.has(id)) throw new Error("Variant ID collision; try again");
      records.set(id, record);
      publish();
      try {
        const startup = await Effect.runPromise(
          Effect.gen(function* () {
            record.workspace = yield* git.create(id);
            const batch = yield* store.execute({
              tag: "List",
              status: "pending",
            });
            if (batch.tag !== "many" || batch.annotations.length === 0)
              return yield* Effect.fail(
                new WorkspaceError({
                  reason:
                    "Queue at least one pending annotation before creating variants",
                }),
              );
            const contexts = [];
            for (const annotation of batch.annotations) {
              const context = yield* store.execute({
                tag: "Get",
                id: annotationId(annotation.id),
              });
              if (context.tag !== "context")
                throw new Error("Annotation context unavailable");
              contexts.push(yield* artifacts.save(context));
            }
            const port = yield* ports.allocate;
            const devArgv = request.dev.map((arg) =>
              arg.replaceAll("{port}", String(port)),
            ) as [string, ...string[]];
            const cwd = record.workspace.path;
            const dev = yield* processes.start(devArgv, "" as Prompt, {
              cwd,
              env: { PORT: String(port), HOST: "127.0.0.1" },
            });
            const upstream = `http://127.0.0.1:${port}`;
            yield* Effect.raceFirst(
              readiness.wait(upstream),
              dev.exited.pipe(
                Effect.flatMap((code) =>
                  Effect.fail(
                    new VariantReadyError({
                      reason: `Dev server exited with code ${code} before startup`,
                    }),
                  ),
                ),
              ),
            );
            const handle = yield* proxy.start({
              ...options,
              upstream,
              port: 0,
            });
            const prompt =
              `${formatPrompt(contexts)}\nWork only in this variant worktree. Do not call mark_applied on the original project. Leave changes for the user to compare and pick.\n` as Prompt;
            const agent = yield* processes.start(
              request.agent as [string, ...string[]],
              prompt,
              { cwd },
            );
            return { dev, agent, origin: handle.origin };
          }).pipe(Effect.provideService(Scope.Scope, scope), Effect.result),
          { signal: controller.signal },
        );
        if (startup._tag === "Failure") throw new Error(startup.failure.reason);
        const handles = startup.success;
        if (closing) {
          await close(record);
          return;
        }
        await dispatch(record, { tag: "Started", origin: handles.origin });
        const monitor = Effect.runPromise(
          Effect.gen(function* () {
            const result = yield* Effect.raceFirst(
              handles.agent.exited.pipe(
                Effect.map((code) => ({ tag: "agent" as const, code })),
              ),
              handles.dev.exited.pipe(
                Effect.map((code) => ({ tag: "dev" as const, code })),
              ),
            );
            if (result.tag === "dev") {
              yield* Effect.promise(() =>
                dispatch(record, {
                  tag: "Failed",
                  reason: `Dev server exited with code ${result.code}`,
                }),
              );
              return;
            }
            yield* Effect.promise(() =>
              dispatch(record, { tag: "AgentExited", code: result.code }),
            );
            if (result.code === 0) {
              const code = yield* handles.dev.exited;
              yield* Effect.promise(() =>
                dispatch(record, {
                  tag: "Failed",
                  reason: `Dev server exited with code ${code}`,
                }),
              );
            }
          }),
          { signal: controller.signal },
        ).catch(async (error: unknown) => {
          if (record.state.tag === "failed") throw error;
          if (
            !closing &&
            record.state.tag !== "discarded" &&
            record.state.tag !== "picked"
          )
            await dispatch(record, {
              tag: "Failed",
              reason:
                error instanceof Error
                  ? error.message
                  : "Variant process failed",
            });
        });
        monitors.add(monitor);
        void monitor.then(
          () => monitors.delete(monitor),
          (error: unknown) => {
            publish();
            for (const listener of listeners)
              listener(
                JSON.stringify({
                  tag: "variants/error",
                  message:
                    error instanceof Error
                      ? error.message
                      : "Variant cleanup failed",
                } satisfies VariantResponse),
              );
          },
        );
      } catch (error) {
        if (!closing)
          await dispatch(record, {
            tag: "Failed",
            reason:
              error instanceof Error
                ? error.message
                : "Could not start variant",
          });
        else await close(record);
      }
    };
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        closing = true;
        controller.abort();
        listeners.clear();
        const settled = await Promise.allSettled([actions, ...monitors]);
        const closed = await Promise.allSettled(
          [...records.values()].map(close),
        );
        const failures = [...settled, ...closed].flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, "Variant cleanup failed");
      }),
    );
    return {
      connect: (send: (message: string) => void): QueueConnection => {
        let disposed = false;
        const reply = (value: string) => {
          if (!disposed) send(value);
        };
        listeners.add(reply);
        reply(snapshot());
        return {
          receive: (message) => {
            actions = actions
              .then(async () => {
                if (closing || disposed) return;
                if (typeof message !== "string" || message.length > 65536)
                  throw new Error("Invalid variant request");
                const request = Schema.decodeUnknownSync(VariantRequest, {
                  onExcessProperty: "error",
                })(JSON.parse(message));
                if (request.tag === "variant/create") {
                  await create(request);
                  return;
                }
                const record = records.get(variantId(request.id));
                if (!record) throw new Error("Variant no longer exists");
                if (
                  request.tag === "variant/pick" &&
                  record.state.tag !== "ready"
                )
                  throw new Error(
                    "Wait for the agent to finish before picking a variant",
                  );
                await dispatch(record, {
                  tag: request.tag === "variant/pick" ? "Pick" : "Discard",
                });
              })
              .catch((error: unknown) =>
                reply(
                  JSON.stringify({
                    tag: "variants/error",
                    message:
                      error instanceof Error
                        ? error.message
                        : "Variant operation failed",
                  } satisfies VariantResponse),
                ),
              );
            return actions;
          },
          dispose: async () => {
            disposed = true;
            listeners.delete(reply);
          },
        };
      },
    } satisfies VariantEndpoint;
  });
