import { expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect } from "effect";
import { annotationForDraft } from "../core/annotation-policy";
import { type Input, type State, step } from "../core/status";
import { AgentStore } from "./agent-store";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { AnnotationStore, annotationStoreDirectory } from "./annotation-store";
import { StatusStore } from "./status-store";

const draft = sampleDraft(),
  item = { ...annotationForDraft(draft), id: draft.id };
function check(inputs: readonly Input[]) {
  const rank = { pending: 0, sent: 1, applied: 2, resolved: 3 };
  for (const status of ["pending", "sent", "applied", "resolved"] as const) {
    let state: State = { tag: "ready", annotations: [{ ...item, status }] };
    for (const input of inputs) {
      const [next, commands] = step(state, input);
      expect(next).toBe(state);
      for (const command of commands)
        if (command.tag === "Write") {
          const updated = command.annotations[0],
            prior = state.annotations[0];
          expect(rank[updated.status]).toBeGreaterThan(rank[prior.status]);
          expect({ ...updated, status: prior.status }).toEqual(prior);
          if (input.tag === "Resolve") expect(prior.status).toBe("applied");
          state = { ...state, annotations: [updated] };
          expect(step(state, input)[1]).toEqual([]);
        }
    }
  }
}
test("generated monotonicStatus, preserveContext, userResolvesAppliedOnly and duplicateIsQuiet with shrinking", () => {
  const domain: Input[] = [
    { tag: "Sent", ids: [draft.id] },
    { tag: "Sent", ids: [] },
    { tag: "Resolve", id: draft.id },
  ];
  let seed = 159;
  for (let i = 0; i < 100; i++) {
    let inputs = Array.from({ length: 40 }, () => {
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
test("real status store persists sent/applied/resolved, protects context and rejects early resolution", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/status-store-"));
  await Effect.runPromise(
    Effect.gen(function* () {
      const annotations = yield* AnnotationStore,
        status = yield* StatusStore,
        agents = yield* AgentStore;
      const created = yield* annotations.create(draft, parsePng(pngData));
      expect(
        (yield* status
          .change({ tag: "Resolve", id: draft.id })
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      yield* status.change({ tag: "Sent", ids: [draft.id] });
      expect((yield* annotations.get(draft.id))?.status).toBe("sent");
      yield* agents.execute({ tag: "Apply", id: draft.id });
      yield* status.change({ tag: "Sent", ids: [draft.id] });
      expect((yield* annotations.get(draft.id))?.status).toBe("applied");
      yield* status.change({ tag: "Resolve", id: draft.id });
      yield* status.change({ tag: "Resolve", id: draft.id });
      expect(yield* annotations.get(draft.id)).toEqual({
        ...created,
        status: "resolved",
      });
      expect((yield* status.history).map((item) => item.status)).toEqual([
        "resolved",
      ]);
    }).pipe(Effect.provide(annotationStoreDirectory(project))),
  );
});
