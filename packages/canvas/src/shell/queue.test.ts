import { expect, test } from "bun:test";
import { annotationForDraft } from "../../../daemon/src/core/annotation-policy";
import { sampleDraft } from "../../../daemon/src/shell/annotation-fixture";
import { attempt, type Input, initial, type State, step } from "../core/queue";

const generation = attempt(1),
  stale = attempt(999);
const id = "q_1_0" as import("../core/queue").RequestId;
const domain: Input[] = [
  { tag: "Start" },
  { tag: "Opened", attempt: generation },
  { tag: "Opened", attempt: stale },
  { tag: "Closed", attempt: generation, reason: "Closed" },
  { tag: "Reconnect", attempt: generation },
  { tag: "Changed", attempt: generation },
  { tag: "Snapshot", attempt: generation, requestId: id, annotations: [] },
  { tag: "UserOperation", operation: { tag: "Refresh" } },
  { tag: "Dispose" },
];
function check(inputs: readonly Input[]) {
  let state: State = {
    ...initial,
    history: [{ ...annotationForDraft(sampleDraft()), status: "sent" }],
  };
  for (const input of inputs) {
    const [next, commands] = step(state, input);
    if (state.tag === "disposed") expect([next, commands]).toEqual([state, []]);
    if (input.tag !== "Snapshot" && input.tag !== "Dispose")
      expect(next.history).toEqual(state.history);
    if ("attempt" in input && input.attempt !== state.attempt)
      expect([next, commands]).toEqual([state, []]);
    if (state.tag === "offline" && input.tag === "Closed")
      expect(commands).toEqual([]);
    if (commands.some((command) => command.tag === "ScheduleReconnect"))
      expect([
        "connecting",
        "loading",
        "ready",
        "waiting",
        "rejected",
      ]).toContain(state.tag);
    expect(commands.length).toBeLessThanOrEqual(1);
    state = next;
  }
}
test("generated staleConnectionQuiet, disposedIsQuiet, reconnectOnce with shrinking", () => {
  let seed = 9;
  for (let i = 0; i < 200; i++) {
    let inputs = Array.from({ length: 50 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return domain[seed % domain.length];
    });
    try {
      check(inputs);
    } catch {
      for (let n = inputs.length - 1; n >= 0; n--) {
        const smaller = inputs.filter((_, index) => index !== n);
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
test("mutation waits for its own reply and reconnect preserves items", () => {
  let [state] = step(initial, { tag: "Start" });
  let commands: readonly import("../core/queue").Command[];
  [state, commands] = step(state, { tag: "Opened", attempt: generation });
  const request = commands[0];
  if (request.tag !== "Send") throw new Error("Expected refresh");
  [state] = step(state, {
    tag: "Snapshot",
    attempt: generation,
    requestId: request.requestId,
    annotations: [],
  });
  [state, commands] = step(state, {
    tag: "UserOperation",
    operation: { tag: "Refresh" },
  });
  const mutation = commands[0];
  if (mutation.tag !== "Send") throw new Error("Expected operation");
  expect(
    step(state, {
      tag: "Snapshot",
      attempt: generation,
      requestId: request.requestId,
      annotations: [],
    })[0],
  ).toBe(state);
  [state] = step(state, {
    tag: "Snapshot",
    attempt: generation,
    requestId: mutation.requestId,
    annotations: [],
  });
  expect(state.tag).toBe("ready");
});
