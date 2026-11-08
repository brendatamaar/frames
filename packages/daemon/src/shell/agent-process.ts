import { Context, Data, Effect, Layer, type Scope } from "effect";
import type { Prompt } from "../core/delivery";
export class AgentProcessError extends Data.TaggedError("AgentProcessError")<{
  readonly reason: string;
}> {}
export class AgentProcess extends Context.Service<
  AgentProcess,
  {
    readonly start: (
      argv: readonly [string, ...string[]],
      prompt: Prompt,
      options?: {
        readonly cwd?: string;
        readonly env?: Record<string, string>;
      },
    ) => Effect.Effect<
      { readonly exited: Effect.Effect<number, AgentProcessError> },
      AgentProcessError,
      Scope.Scope
    >;
  }
>()("frames/AgentProcess") {}
const absent = (error: unknown) =>
  error !== null &&
  typeof error === "object" &&
  "code" in error &&
  error.code === "ESRCH";
export const AgentProcessLive = Layer.succeed(AgentProcess, {
  start: (argv, prompt, options) =>
    Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            Bun.spawn([...argv], {
              stdin: "pipe",
              cwd: options?.cwd,
              env: { ...process.env, ...options?.env },
              stdout: "inherit",
              stderr: "inherit",
              detached: process.platform !== "win32",
            }),
          catch: () =>
            new AgentProcessError({
              reason: "Could not start the headless agent command",
            }),
        }),
        (child) =>
          Effect.promise(async () => {
            if (process.platform === "win32") {
              if (child.exitCode === null) {
                const result = Bun.spawnSync(
                  ["taskkill", "/PID", String(child.pid), "/T", "/F"],
                  { stdout: "ignore", stderr: "ignore" },
                );
                if (result.exitCode !== 0 && child.exitCode === null)
                  throw new Error("Could not stop the agent process tree");
              }
            } else {
              const signal = (name: NodeJS.Signals) => {
                try {
                  process.kill(-child.pid, name);
                } catch (error) {
                  if (!absent(error)) throw error;
                }
              };
              signal("SIGTERM");
              let timer: ReturnType<typeof setTimeout> | undefined;
              try {
                await Promise.race([
                  child.exited,
                  new Promise<void>((done) => {
                    timer = setTimeout(done, 500);
                  }),
                ]);
              } finally {
                if (timer !== undefined) clearTimeout(timer);
              }
              signal("SIGKILL");
            }
            await child.exited;
          }),
      );
      yield* Effect.tryPromise({
        try: async () => {
          await child.stdin.write(prompt);
          await child.stdin.end();
        },
        catch: () =>
          new AgentProcessError({
            reason: "Could not deliver the prompt to the headless agent",
          }),
      });
      return {
        exited: Effect.tryPromise({
          try: () => child.exited,
          catch: () =>
            new AgentProcessError({
              reason: "Could not read the agent exit status",
            }),
        }),
      };
    }),
});
