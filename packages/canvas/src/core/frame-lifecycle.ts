export type Attempt = number & { readonly __captureAttempt: unique symbol };
export function attempt(value: number): Attempt {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid capture attempt");
  return value as Attempt;
}
export type Snapshot = string & { readonly __snapshot: unique symbol };
export function snapshot(value: string): Snapshot {
  if (
    value.length > 16 * 1024 * 1024 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)
  )
    throw new Error("Invalid frame snapshot");
  return value as Snapshot;
}
export type Visibility = "visible" | "hidden";
interface Base {
  readonly attempt: Attempt;
}
export type State = Base &
  (
    | { readonly tag: "loading"; readonly visibility: Visibility }
    | { readonly tag: "live" | "capturing" | "disposed" }
    | { readonly tag: "paused"; readonly image: Snapshot }
    | { readonly tag: "unavailable"; readonly reason: string }
  );
export const initial: State = {
  tag: "loading",
  visibility: "visible",
  attempt: attempt(0),
};
export type Input =
  | { readonly tag: "Visibility"; readonly visibility: Visibility }
  | { readonly tag: "Loaded" }
  | {
      readonly tag: "Captured";
      readonly attempt: Attempt;
      readonly image: Snapshot;
    }
  | {
      readonly tag: "Failed";
      readonly attempt: Attempt;
      readonly reason: string;
    }
  | { readonly tag: "Dispose" };
export type Command = { readonly tag: "Capture"; readonly attempt: Attempt };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (state.tag === "disposed") return [state, []];
  if ("attempt" in input && input.attempt !== state.attempt) return [state, []];
  if (input.tag === "Dispose")
    return [{ tag: "disposed", attempt: state.attempt }, []];
  if (input.tag === "Visibility") {
    if (state.tag === "loading")
      return [{ ...state, visibility: input.visibility }, []];
    if (input.visibility === "visible") {
      if (state.tag === "paused")
        return [
          { tag: "loading", visibility: "visible", attempt: state.attempt },
          [],
        ];
      if (state.tag === "capturing" || state.tag === "unavailable")
        return [{ tag: "live", attempt: state.attempt }, []];
    } else if (state.tag === "live") {
      const next = attempt(state.attempt + 1);
      return [
        { tag: "capturing", attempt: next },
        [{ tag: "Capture", attempt: next }],
      ];
    }
  }
  if (input.tag === "Loaded" && state.tag === "loading") {
    if (state.visibility === "visible")
      return [{ tag: "live", attempt: state.attempt }, []];
    const next = attempt(state.attempt + 1);
    return [
      { tag: "capturing", attempt: next },
      [{ tag: "Capture", attempt: next }],
    ];
  }
  if (state.tag === "capturing") {
    if (input.tag === "Captured")
      return [
        { tag: "paused", attempt: state.attempt, image: input.image },
        [],
      ];
    if (input.tag === "Failed")
      return [
        { tag: "unavailable", attempt: state.attempt, reason: input.reason },
        [],
      ];
  }
  return [state, []];
}
