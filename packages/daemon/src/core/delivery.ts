import type { Annotation } from "@frames/protocol/types";
export type Prompt = string & { readonly __prompt: unique symbol };
export type ImagePath = string & { readonly __imagePath: unique symbol };
export interface Context {
  readonly annotation: Annotation;
  readonly imagePath: ImagePath;
}
export function formatPrompt(contexts: readonly Context[]): Prompt {
  return `Apply the following annotation comments to the real application code. Use the source locations when present; otherwise use the selector and DOM context. Read the cropped PNGs at the listed local paths. Preserve unrelated behavior.\n\n${JSON.stringify(
    contexts.map(({ annotation, imagePath }) => ({
      ...annotation,
      screenshot: imagePath,
    })),
    null,
    2,
  )}\n` as Prompt;
}
export type Mode =
  | { readonly tag: "preview" }
  | { readonly tag: "agent"; readonly argv: readonly [string, ...string[]] };
interface Active {
  readonly mode: Mode;
}
export type State =
  | { readonly tag: "idle" }
  | ({ readonly tag: "loading" } & Active)
  | ({
      readonly tag: "preparing";
      readonly annotations: readonly Annotation[];
    } & Active)
  | {
      readonly tag: "ready";
      readonly prompt: Prompt;
      readonly mode: Extract<Mode, { readonly tag: "agent" }>;
      readonly annotations: readonly Annotation[];
    }
  | {
      readonly tag: "running";
      readonly mode: Extract<Mode, { readonly tag: "agent" }>;
    }
  | { readonly tag: "complete" | "stopped" }
  | { readonly tag: "failed"; readonly reason: string };
export type Input =
  | { readonly tag: "Start"; readonly mode: Mode }
  | { readonly tag: "Loaded"; readonly annotations: readonly Annotation[] }
  | { readonly tag: "Prepared"; readonly prompt: Prompt }
  | { readonly tag: "AgentStarted" }
  | { readonly tag: "AgentExited"; readonly code: number }
  | { readonly tag: "Failed"; readonly reason: string }
  | { readonly tag: "StopRequested" };
export type Command =
  | { readonly tag: "LoadBatch" }
  | {
      readonly tag: "PreparePromptAndImages";
      readonly annotations: readonly Annotation[];
    }
  | { readonly tag: "MarkSent"; readonly annotations: readonly Annotation[] }
  | { readonly tag: "PrintEmpty" }
  | { readonly tag: "PrintPrompt"; readonly prompt: Prompt }
  | {
      readonly tag: "StartAgent";
      readonly prompt: Prompt;
      readonly argv: readonly [string, ...string[]];
    }
  | { readonly tag: "ReportError"; readonly reason: string }
  | { readonly tag: "ReleaseScope" };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (
    state.tag === "complete" ||
    state.tag === "failed" ||
    state.tag === "stopped"
  )
    return [state, []];
  switch (input.tag) {
    case "Start":
      if (state.tag === "idle")
        return [{ tag: "loading", mode: input.mode }, [{ tag: "LoadBatch" }]];
      break;
    case "Loaded":
      if (state.tag === "loading")
        return input.annotations.length
          ? [
              {
                tag: "preparing",
                mode: state.mode,
                annotations: input.annotations,
              },
              [
                {
                  tag: "PreparePromptAndImages",
                  annotations: input.annotations,
                },
              ],
            ]
          : [{ tag: "complete" }, [{ tag: "PrintEmpty" }]];
      break;
    case "Prepared":
      if (state.tag === "preparing")
        return state.mode.tag === "preview"
          ? [
              { tag: "complete" },
              [{ tag: "PrintPrompt", prompt: input.prompt }],
            ]
          : [
              {
                tag: "ready",
                mode: state.mode,
                prompt: input.prompt,
                annotations: state.annotations,
              },
              [
                {
                  tag: "StartAgent",
                  prompt: input.prompt,
                  argv: state.mode.argv,
                },
              ],
            ];
      break;
    case "AgentStarted":
      if (state.tag === "ready")
        return [
          { tag: "running", mode: state.mode },
          [{ tag: "MarkSent", annotations: state.annotations }],
        ];
      break;
    case "AgentExited":
      if (state.tag === "running") {
        const reason = `Agent exited with code ${input.code}`;
        return input.code === 0
          ? [{ tag: "complete" }, []]
          : [{ tag: "failed", reason }, [{ tag: "ReportError", reason }]];
      }
      break;
    case "Failed":
      return [
        { tag: "failed", reason: input.reason },
        [{ tag: "ReportError", reason: input.reason }],
      ];
    case "StopRequested":
      return [{ tag: "stopped" }, [{ tag: "ReleaseScope" }]];
  }
  return [state, []];
}
export function run(state: State, inputs: readonly Input[]) {
  return inputs.reduce<readonly [State, readonly Command[]]>(
    ([current, commands], input) => {
      const [next, emitted] = step(current, input);
      return [next, [...commands, ...emitted]];
    },
    [state, []],
  );
}
