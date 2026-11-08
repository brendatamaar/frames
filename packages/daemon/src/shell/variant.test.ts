import { expect, test } from "bun:test";
import {
  type Input,
  label,
  type State,
  step,
  variantId,
} from "../core/variant";
import { parseOrigin } from "./proxy-boundary";

test("generated terminalIsQuiet, readyOnlyAfterSuccess, pickOnlyReady and failuresRelease with shrinking", () => {
  const domain: Input[] = [
    { tag: "Started", origin: parseOrigin("http://127.0.0.1:1234") },
    { tag: "AgentExited", code: 0 },
    { tag: "AgentExited", code: 1 },
    { tag: "Failed", reason: "dev crashed" },
    { tag: "Discard" },
    { tag: "Pick" },
    { tag: "Picked" },
    { tag: "Shutdown" },
  ];
  const check = (inputs: readonly Input[]) => {
    let state: State = {
      tag: "starting",
      id: variantId(`v_${"a".repeat(16)}`),
      label: label("A"),
    };
    for (const input of inputs) {
      const [next, commands] = step(state, input);
      if (["picked", "discarded"].includes(state.tag))
        expect([next, commands]).toEqual([state, []]);
      if (next.tag === "ready" && state.tag !== "ready")
        expect(input).toEqual({ tag: "AgentExited", code: 0 });
      if (commands.some((command) => command.tag === "ApplyChanges")) {
        expect(state.tag).toBe("ready");
        expect(input.tag).toBe("Pick");
      }
      if (next.tag === "failed" && state.tag !== "failed")
        expect(commands).toEqual([{ tag: "Release" }]);
      state = next;
    }
  };
  let seed = 49;
  for (let i = 0; i < 200; i++) {
    let inputs = Array.from({ length: 40 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return domain[(seed >>> 16) % domain.length];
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

test("ready requires successful agent exit and only ready candidates can be picked", () => {
  const initial: State = {
    tag: "starting",
    id: variantId(`v_${"b".repeat(16)}`),
    label: label("Candidate"),
  };
  const running = step(initial, {
    tag: "Started",
    origin: parseOrigin("http://127.0.0.1:1234"),
  })[0];
  expect(step(running, { tag: "Pick" })[1]).toEqual([]);
  expect(step(running, { tag: "AgentExited", code: 1 })[0].tag).toBe("failed");
  const ready = step(running, { tag: "AgentExited", code: 0 })[0];
  expect(ready.tag).toBe("ready");
  expect(step(ready, { tag: "Pick" })[1]).toEqual([{ tag: "ApplyChanges" }]);
});
