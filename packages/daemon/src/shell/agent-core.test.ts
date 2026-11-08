import { expect, test } from "bun:test";
import { AnnotationComment } from "@frames/protocol/schema";
import { Schema } from "effect";
import {
  type Input as AgentInput,
  step as agentStep,
  replyId,
} from "../core/agent";
import { annotationForDraft } from "../core/annotation-policy";
import { formatPrompt, type Input, type State, step } from "../core/delivery";
import { sampleDraft } from "./annotation-fixture";

const draft = sampleDraft(),
  annotation = annotationForDraft(draft);
const prompt = formatPrompt([
  {
    annotation,
    imagePath:
      "/project/.frames/delivery/shot.png" as import("../core/delivery").ImagePath,
  },
]);
function generated<I>(
  domain: readonly I[],
  check: (inputs: readonly I[]) => void,
) {
  let seed = 53;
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
}
test("generated agent preserveContext, noDowngrade and pending filters", () => {
  const reply = {
    id: replyId(`reply_${"a".repeat(32)}`),
    comment: Schema.decodeUnknownSync(AnnotationComment)("Implemented"),
    createdAt: "2026-11-09T00:00:00.000Z",
  };
  const domain: AgentInput[] = [
    { tag: "List", status: "pending" },
    { tag: "List", status: "all" },
    { tag: "Get", id: draft.id },
    { tag: "Apply", id: draft.id },
    { tag: "Reply", id: draft.id, reply },
  ];
  generated(domain, (inputs) => {
    for (const status of ["pending", "sent", "applied", "resolved"] as const) {
      let state: import("../core/agent").State = {
        tag: "ready",
        annotations: [{ ...annotation, id: draft.id, status }],
        order: [],
      };
      for (const input of inputs) {
        const [next, commands] = agentStep(state, input);
        expect(next).toBe(state);
        for (const command of commands) {
          if (
            command.tag === "ReturnMany" &&
            input.tag === "List" &&
            input.status === "pending"
          )
            expect(
              command.annotations.every((item) => item.status === "pending"),
            ).toBe(true);
          if (command.tag === "WriteAnnotation") {
            const prior = state.annotations[0];
            expect(command.annotation.target).toEqual(prior.target);
            expect(command.annotation.comment).toBe(prior.comment);
            if (input.tag === "Apply") {
              expect(["pending", "sent"]).toContain(prior.status);
              expect(command.annotation.status).toBe("applied");
              expect(command.annotation.replies).toEqual(prior.replies);
            }
            if (input.tag === "Reply") {
              expect(command.annotation.status).toBe(prior.status);
              expect(command.annotation.replies.length).toBe(
                prior.replies.length + 1,
              );
            }
            state = {
              ...state,
              annotations: [{ ...command.annotation, id: draft.id }],
            };
          }
        }
      }
    }
  });
});
test("generated delivery previewNeverSpawns, startOnce and terminalIsQuiet", () => {
  const domain: Input[] = [
    { tag: "Start", mode: { tag: "preview" } },
    { tag: "Start", mode: { tag: "agent", argv: ["fake-agent"] } },
    { tag: "Loaded", annotations: [] },
    { tag: "Loaded", annotations: [annotation] },
    { tag: "Prepared", prompt },
    { tag: "AgentStarted" },
    { tag: "AgentExited", code: 0 },
    { tag: "AgentExited", code: 1 },
    { tag: "Failed", reason: "Unavailable" },
    { tag: "StopRequested" },
  ];
  generated(domain, (inputs) => {
    let state: State = { tag: "idle" },
      starts = 0;
    for (const input of inputs) {
      const result = step(state, input);
      if (["complete", "failed", "stopped"].includes(state.tag))
        expect(result).toEqual([state, []]);
      if ("mode" in state && state.mode.tag === "preview")
        expect(result[1].some((command) => command.tag === "StartAgent")).toBe(
          false,
        );
      starts += result[1].filter(
        (command) => command.tag === "StartAgent",
      ).length;
      expect(starts).toBeLessThanOrEqual(1);
      state = result[0];
    }
  });
});
test("prompt preserves structured context and uses local image paths", () => {
  expect(prompt).toContain(annotation.comment);
  expect(prompt).toContain(annotation.target.selector);
  expect(prompt).toContain("/project/.frames/delivery/shot.png");
  expect(prompt).not.toContain("screenshotData");
});
