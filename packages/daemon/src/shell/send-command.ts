import { Effect, type Scope } from "effect";
import {
  type Context,
  formatPrompt,
  type Input,
  type Mode,
  type State,
  step,
} from "../core/delivery";
import type { Origin } from "../core/proxy-policy";
import { AgentGateway, type GatewayConnection } from "./agent-gateway";
import { AgentProcess } from "./agent-process";
import { CliRuntime } from "./cli-runtime";
import { DeliveryArtifacts } from "./delivery-artifacts";
export const runSendCommand = (origin: Origin, mode: Mode, token?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const gateway = yield* AgentGateway,
        agent = yield* AgentProcess,
        artifacts = yield* DeliveryArtifacts,
        runtime = yield* CliRuntime;
      const watcher = yield* runtime.watchStop;
      let state: State = { tag: "idle" },
        connection: GatewayConnection | undefined;
      const dispatch = (
        input: Input,
      ): Effect.Effect<void, never, Scope.Scope> =>
        Effect.gen(function* () {
          const [next, commands] = step(state, input);
          state = next;
          for (const command of commands) {
            switch (command.tag) {
              case "LoadBatch": {
                const result = yield* Effect.gen(function* () {
                  connection = yield* gateway.connect(origin, token);
                  return {
                    tag: "Loaded" as const,
                    annotations: yield* connection.list,
                  };
                }).pipe(
                  Effect.catchTag("GatewayError", (error) =>
                    Effect.succeed<Input>({
                      tag: "Failed",
                      reason: error.reason,
                    }),
                  ),
                );
                yield* dispatch(result);
                break;
              }
              case "PreparePromptAndImages": {
                if (!connection)
                  throw new Error("Delivery gateway not acquired");
                const current = connection;
                const result = yield* Effect.gen(function* () {
                  const contexts: Context[] = [];
                  for (const annotation of command.annotations) {
                    const context = yield* current.get(annotation.id);
                    if (context.annotation.status !== "pending")
                      return {
                        tag: "Failed" as const,
                        reason: "Annotation queue changed; run send again",
                      };
                    contexts.push(yield* artifacts.save(context));
                  }
                  return {
                    tag: "Prepared" as const,
                    prompt: formatPrompt(contexts),
                  };
                }).pipe(
                  Effect.catchTag("GatewayError", (error) =>
                    Effect.succeed<Input>({
                      tag: "Failed",
                      reason: error.reason,
                    }),
                  ),
                  Effect.catchTag("ArtifactError", (error) =>
                    Effect.succeed<Input>({
                      tag: "Failed",
                      reason: error.reason,
                    }),
                  ),
                );
                yield* dispatch(result);
                break;
              }
              case "StartAgent": {
                const result = yield* Effect.gen(function* () {
                  const process = yield* agent.start(
                    command.argv,
                    command.prompt,
                  );
                  yield* dispatch({ tag: "AgentStarted" });
                  if ((state as State).tag === "failed")
                    return { tag: "AgentExited" as const, code: 1 };
                  return {
                    tag: "AgentExited" as const,
                    code: yield* process.exited,
                  };
                }).pipe(
                  Effect.catchTag("AgentProcessError", (error) =>
                    Effect.succeed<Input>({
                      tag: "Failed",
                      reason: error.reason,
                    }),
                  ),
                );
                yield* dispatch(result);
                break;
              }
              case "MarkSent": {
                if (!connection)
                  throw new Error("Delivery gateway not acquired");
                const result = yield* connection
                  .sent(command.annotations.map((item) => item.id))
                  .pipe(Effect.result);
                if (result._tag === "Failure")
                  yield* dispatch({
                    tag: "Failed",
                    reason: result.failure.reason,
                  });
                break;
              }
              case "PrintPrompt":
                yield* runtime.out(command.prompt);
                break;
              case "PrintEmpty":
                yield* runtime.out("No pending annotations.");
                break;
              case "ReportError":
                yield* runtime.error(command.reason);
                break;
              case "ReleaseScope":
                break;
            }
          }
        });
      const work = dispatch({ tag: "Start", mode }).pipe(
        Effect.map(() => (state.tag === "failed" ? 1 : 0)),
      );
      const stop = watcher.stopped.pipe(
        Effect.flatMap(() => dispatch({ tag: "StopRequested" })),
        Effect.map(() => 0),
      );
      return yield* Effect.raceFirst(work, stop);
    }),
  );
