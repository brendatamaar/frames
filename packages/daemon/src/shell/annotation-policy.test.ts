import { expect, test } from "bun:test";
import {
  annotationForDraft,
  type Input,
  step,
} from "../core/annotation-policy";
import { sampleDraft } from "./annotation-fixture";

test("generated idempotentCreate and no conflict overwrites with shrinking", () => {
  const annotation = annotationForDraft(sampleDraft());
  const domain: Input[] = [
    { tag: "Propose", annotation, sameImage: true },
    { tag: "Propose", annotation, existing: annotation, sameImage: true },
    { tag: "Propose", annotation, existing: annotation, sameImage: false },
    {
      tag: "Propose",
      annotation,
      existing: { ...annotation, comment: "different" },
      sameImage: true,
    },
  ];
  const check = (inputs: readonly Input[]) => {
    for (const input of inputs) {
      const state = { tag: "ready" } as const;
      const [next, commands] = step(state, input);
      expect(next).toBe(state);
      expect(commands.length).toBe(1);
      if (!input.existing) expect(commands[0].tag).toBe("Write");
      else if (
        !input.sameImage ||
        input.existing.comment !== input.annotation.comment
      )
        expect(commands[0].tag).toBe("Conflict");
      else expect(commands[0].tag).toBe("ReturnExisting");
    }
  };
  let seed = 3;
  for (let i = 0; i < 100; i++) {
    let inputs = Array.from({ length: 60 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return domain[seed % domain.length];
    });
    try {
      check(inputs);
    } catch {
      for (let index = inputs.length - 1; index >= 0; index--) {
        const smaller = inputs.filter((_, n) => index !== n);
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
