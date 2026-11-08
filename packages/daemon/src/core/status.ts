import type { AnnotationId, Item } from "./queue";
export type State = {
  readonly tag: "ready";
  readonly annotations: readonly Item[];
};
export type Input =
  | { readonly tag: "Sent"; readonly ids: readonly AnnotationId[] }
  | { readonly tag: "Resolve"; readonly id: AnnotationId };
export type Command =
  | { readonly tag: "Write"; readonly annotations: readonly Item[] }
  | { readonly tag: "Reject"; readonly reason: string };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (input.tag === "Sent") {
    if (
      input.ids.some((id) => !state.annotations.some((item) => item.id === id))
    )
      return [
        state,
        [{ tag: "Reject", reason: "Annotation no longer exists" }],
      ];
    const changed = state.annotations
      .filter(
        (item) => input.ids.includes(item.id) && item.status === "pending",
      )
      .map((item) => ({ ...item, status: "sent" as const }));
    return [
      state,
      changed.length ? [{ tag: "Write", annotations: changed }] : [],
    ];
  }
  const item = state.annotations.find((item) => item.id === input.id);
  if (item?.status === "resolved") return [state, []];
  if (item?.status !== "applied")
    return [
      state,
      [{ tag: "Reject", reason: "Only applied annotations can be resolved" }],
    ];
  return [
    state,
    [{ tag: "Write", annotations: [{ ...item, status: "resolved" }] }],
  ];
}
