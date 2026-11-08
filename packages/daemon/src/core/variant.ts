import type { Origin } from "./proxy-policy";
export type VariantId = string & { readonly __variantId: unique symbol };
export function variantId(value: string): VariantId {
  if (!/^v_[a-f0-9]{16}$/.test(value)) throw new Error("Invalid variant ID");
  return value as VariantId;
}
export type Label = string & { readonly __variantLabel: unique symbol };
export function label(value: string): Label {
  if (!value.trim() || value.length > 80)
    throw new Error("Variant name must contain 1–80 characters");
  return value.trim() as Label;
}
interface Base {
  readonly id: VariantId;
  readonly label: Label;
}
export type State = Base &
  (
    | { readonly tag: "starting" }
    | { readonly tag: "running" | "ready"; readonly origin: Origin }
    | { readonly tag: "failed"; readonly reason: string }
    | { readonly tag: "discarded" | "picked" }
  );
export type Input =
  | { readonly tag: "Started"; readonly origin: Origin }
  | { readonly tag: "AgentExited"; readonly code: number }
  | { readonly tag: "Failed"; readonly reason: string }
  | { readonly tag: "Discard" | "Shutdown" | "Pick" | "Picked" };
export type Command = {
  readonly tag: "Watch" | "Release" | "ApplyChanges" | "ReleaseAll";
};
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (state.tag === "discarded" || state.tag === "picked") return [state, []];
  if (input.tag === "Discard" || input.tag === "Shutdown")
    return [
      { id: state.id, label: state.label, tag: "discarded" },
      [{ tag: "Release" }],
    ];
  if (state.tag === "failed") return [state, []];
  switch (input.tag) {
    case "Started":
      if (state.tag === "starting")
        return [
          { ...state, tag: "running", origin: input.origin },
          [{ tag: "Watch" }],
        ];
      break;
    case "AgentExited":
      if (state.tag === "running")
        return input.code === 0
          ? [{ ...state, tag: "ready" }, []]
          : [
              {
                id: state.id,
                label: state.label,
                tag: "failed",
                reason: `Agent exited with code ${input.code}`,
              },
              [{ tag: "Release" }],
            ];
      break;
    case "Failed":
      return [
        {
          id: state.id,
          label: state.label,
          tag: "failed",
          reason: input.reason,
        },
        [{ tag: "Release" }],
      ];
    case "Pick":
      if (state.tag === "ready") return [state, [{ tag: "ApplyChanges" }]];
      break;
    case "Picked":
      if (state.tag === "ready")
        return [
          { id: state.id, label: state.label, tag: "picked" },
          [{ tag: "ReleaseAll" }],
        ];
      break;
  }
  return [state, []];
}
