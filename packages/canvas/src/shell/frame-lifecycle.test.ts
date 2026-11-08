import { expect, test } from "bun:test";
import {
  attempt,
  type Input,
  initial,
  type State,
  snapshot,
  step,
} from "../core/frame-lifecycle";

const image = snapshot("data:image/png;base64,AAAA");
test("generated visibleNeverPaused, staleCaptureQuiet, pausedOnlyAfterCapture and disposedQuiet with shrinking", () => {
  const inputs: Input[] = [
    { tag: "Visibility", visibility: "visible" },
    { tag: "Visibility", visibility: "hidden" },
    { tag: "Loaded" },
    { tag: "Captured", attempt: attempt(1), image },
    { tag: "Captured", attempt: attempt(99), image },
    { tag: "Failed", attempt: attempt(1), reason: "failed" },
    { tag: "Dispose" },
  ];
  const check = (events: readonly Input[]) => {
    let state: State = initial;
    for (const input of events) {
      const [next, commands] = step(state, input);
      if (
        state.tag === "disposed" ||
        ("attempt" in input && input.attempt !== state.attempt)
      )
        expect([next, commands]).toEqual([state, []]);
      if (input.tag === "Visibility" && input.visibility === "visible")
        expect(next.tag).not.toBe("paused");
      if (next.tag === "paused" && state.tag !== "paused") {
        expect(state.tag).toBe("capturing");
        expect(input.tag).toBe("Captured");
      }
      if (commands.length) expect(next.tag).toBe("capturing");
      state = next;
    }
  };
  let seed = 71;
  for (let i = 0; i < 200; i++) {
    let events = Array.from({ length: 40 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return inputs[(seed >>> 16) % inputs.length];
    });
    try {
      check(events);
    } catch {
      for (let n = events.length - 1; n >= 0; n--) {
        const smaller = events.filter((_, index) => index !== n);
        try {
          check(smaller);
        } catch {
          events = smaller;
        }
      }
      check(events);
    }
  }
});
test("returning visibility fences a late capture and a newer offscreen attempt", () => {
  let state = step(initial, { tag: "Loaded" })[0];
  state = step(state, { tag: "Visibility", visibility: "hidden" })[0];
  const old = state.attempt;
  state = step(state, { tag: "Visibility", visibility: "visible" })[0];
  expect(step(state, { tag: "Captured", attempt: old, image })[0].tag).toBe(
    "live",
  );
  state = step(state, { tag: "Visibility", visibility: "hidden" })[0];
  expect(step(state, { tag: "Captured", attempt: old, image })[0]).toBe(state);
  state = step(state, { tag: "Captured", attempt: state.attempt, image })[0];
  expect(state.tag).toBe("paused");
  expect(step(state, { tag: "Visibility", visibility: "visible" })[0].tag).toBe(
    "loading",
  );
});
