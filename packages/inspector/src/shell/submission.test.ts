import { expect, test } from "bun:test";
import { type Draft, type Input, type State, step } from "../core/submission";
import { makeDraft } from "./submission-boundary";

const draft = (digit: string): Draft =>
  makeDraft(
    `ann_${digit.repeat(32)}`,
    "2026-11-08T00:00:00Z",
    "Adjust spacing",
    "/",
    { width: 390, height: 900 },
    {
      id: 1 as import("../core/inspection").TargetId,
      tag: "button",
      classes: [],
      selector: "#target",
      styles: {},
      box: { x: 1, y: 2, w: 30, h: 40 },
      context: {
        tag: "domOnly",
        reason: "missing",
        html: '<button id="target">Hello</button>',
      },
    },
  );
const drafts = [draft("a"), draft("b")];
const domain: Input[] = [
  { tag: "Begin", drafts },
  { tag: "Begin", drafts: [] },
  { tag: "Retry" },
  { tag: "Cancel" },
  { tag: "Dispose" },
  ...[...drafts.map((draft) => draft.id), "late"].flatMap((id): Input[] => [
    { tag: "Captured", id, screenshotData: "png" },
    { tag: "Saved", id },
    { tag: "CaptureFailed", id, reason: "capture failed" },
    { tag: "SaveFailed", id, reason: "save failed" },
  ]),
];
function check(inputs: readonly Input[]) {
  let state: State = { tag: "idle" };
  for (const input of inputs) {
    const [next, commands] = step(state, input);
    expect(commands.length).toBeLessThanOrEqual(1);
    if (state.tag === "disposed") expect([next, commands]).toEqual([state, []]);
    if (state.tag === "saveFailed" && input.tag === "Retry")
      expect(commands).toEqual([{ tag: "Persist", payload: state.payload }]);
    if ("index" in state && "index" in next && next.index > state.index) {
      expect(input.tag).toBe("Saved");
      if (input.tag === "Saved")
        expect(input.id).toBe(state.drafts[state.index].id);
      expect(next.index).toBe(state.index + 1);
    }
    if (
      (input.tag === "Saved" ||
        input.tag === "Captured" ||
        input.tag === "SaveFailed" ||
        input.tag === "CaptureFailed") &&
      "index" in state &&
      input.id !== state.drafts[state.index].id
    )
      expect(next).toBe(state);
    state = next;
  }
}
test("generated oneInFlight, advanceOnlyAfterSave, lateResultsQuiet, retrySamePayload, disposedIsQuiet with shrinking", () => {
  let seed = 7;
  for (let round = 0; round < 300; round++) {
    let inputs = Array.from({ length: 60 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return domain[seed % domain.length];
    });
    try {
      check(inputs);
    } catch {
      for (let i = inputs.length - 1; i >= 0; i--) {
        const smaller = inputs.filter((_, index) => index !== i);
        try {
          check(smaller);
        } catch {
          inputs = smaller;
        }
      }
      check(inputs);
    }
  }
});
test("completedNeverRepeated when a later target fails", () => {
  let [state] = step({ tag: "idle" }, { tag: "Begin", drafts });
  [state] = step(state, { tag: "Captured", id: drafts[0].id });
  [state] = step(state, { tag: "Saved", id: drafts[0].id });
  [state] = step(state, {
    tag: "CaptureFailed",
    id: drafts[1].id,
    reason: "retry",
  });
  const [next, commands] = step(state, { tag: "Retry" });
  expect(next).toMatchObject({ tag: "capturing", index: 1 });
  expect(commands).toEqual([{ tag: "Capture", draft: drafts[1] }]);
});
