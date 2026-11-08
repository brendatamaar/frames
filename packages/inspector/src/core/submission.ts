import type { CreateAnnotationInput } from "@frames/protocol/types";
export type Draft = Omit<CreateAnnotationInput, "screenshotData">;
interface Batch {
  readonly drafts: readonly Draft[];
  readonly index: number;
}
export type State =
  | { readonly tag: "idle" }
  | ({ readonly tag: "capturing" } & Batch)
  | ({
      readonly tag: "saving";
      readonly payload: CreateAnnotationInput;
    } & Batch)
  | ({ readonly tag: "captureFailed"; readonly reason: string } & Batch)
  | ({
      readonly tag: "saveFailed";
      readonly payload: CreateAnnotationInput;
      readonly reason: string;
    } & Batch)
  | { readonly tag: "complete"; readonly ids: readonly string[] }
  | { readonly tag: "disposed" };
export type Input =
  | { readonly tag: "Begin"; readonly drafts: readonly Draft[] }
  | {
      readonly tag: "Captured";
      readonly id: string;
      readonly screenshotData?: string;
    }
  | {
      readonly tag: "CaptureFailed";
      readonly id: string;
      readonly reason: string;
    }
  | { readonly tag: "Saved"; readonly id: string }
  | { readonly tag: "SaveFailed"; readonly id: string; readonly reason: string }
  | { readonly tag: "Retry" }
  | { readonly tag: "Cancel" }
  | { readonly tag: "Dispose" };
export type Command =
  | { readonly tag: "Capture"; readonly draft: Draft }
  | { readonly tag: "Persist"; readonly payload: CreateAnnotationInput };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (state.tag === "disposed") return [state, []];
  switch (input.tag) {
    case "Begin":
      if (
        (state.tag === "idle" || state.tag === "complete") &&
        input.drafts.length > 0 &&
        new Set(input.drafts.map((draft) => draft.id)).size ===
          input.drafts.length
      )
        return [
          { tag: "capturing", drafts: input.drafts, index: 0 },
          [{ tag: "Capture", draft: input.drafts[0] }],
        ];
      break;
    case "Captured":
      if (
        state.tag === "capturing" &&
        state.drafts[state.index].id === input.id
      ) {
        const payload = {
          ...state.drafts[state.index],
          ...(input.screenshotData === undefined
            ? {}
            : { screenshotData: input.screenshotData }),
        };
        return [
          { ...state, tag: "saving", payload },
          [{ tag: "Persist", payload }],
        ];
      }
      break;
    case "CaptureFailed":
      if (
        state.tag === "capturing" &&
        state.drafts[state.index].id === input.id
      )
        return [{ ...state, tag: "captureFailed", reason: input.reason }, []];
      break;
    case "Saved":
      if (state.tag === "saving" && state.payload.id === input.id) {
        const index = state.index + 1;
        return index === state.drafts.length
          ? [
              { tag: "complete", ids: state.drafts.map((draft) => draft.id) },
              [],
            ]
          : [
              { tag: "capturing", drafts: state.drafts, index },
              [{ tag: "Capture", draft: state.drafts[index] }],
            ];
      }
      break;
    case "SaveFailed":
      if (state.tag === "saving" && state.payload.id === input.id)
        return [{ ...state, tag: "saveFailed", reason: input.reason }, []];
      break;
    case "Retry":
      if (state.tag === "captureFailed")
        return [
          { tag: "capturing", drafts: state.drafts, index: state.index },
          [{ tag: "Capture", draft: state.drafts[state.index] }],
        ];
      if (state.tag === "saveFailed")
        return [
          {
            tag: "saving",
            drafts: state.drafts,
            index: state.index,
            payload: state.payload,
          },
          [{ tag: "Persist", payload: state.payload }],
        ];
      break;
    case "Cancel":
      if (state.tag === "captureFailed" || state.tag === "saveFailed")
        return [{ tag: "idle" }, []];
      break;
    case "Dispose":
      return [{ tag: "disposed" }, []];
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
