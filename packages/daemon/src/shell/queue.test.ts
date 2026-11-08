import { expect, test } from "bun:test";
import type { AnnotationComment } from "@frames/protocol/types";
import { annotationForDraft } from "../core/annotation-policy";
import {
  type Input,
  type Item,
  pending,
  type State,
  step,
} from "../core/queue";
import { parseCreate } from "./annotation-boundary";
import { sampleDraft } from "./annotation-fixture";

const one = parseCreate(sampleDraft());
const two = parseCreate({ ...one, id: `ann_${"b".repeat(32)}` });
const id1 = one.id,
  id2 = two.id;
const records: Item[] = [
  { ...annotationForDraft(one), id: id1 },
  { ...annotationForDraft(two), id: id2 },
];
test("generated pendingOnly, exactOrder, preserveRecords and noDeliveredMutation with shrinking", () => {
  const inputs: Input[] = [
    { tag: "Refresh" },
    { tag: "ChangeComment", id: id1, comment: "Changed" as AnnotationComment },
    { tag: "Discard", id: id1 },
    { tag: "Order", ids: [id2, id1] },
    { tag: "Order", ids: [id1, id1] },
    { tag: "Order", ids: [] },
  ];
  const check = (events: readonly Input[]) => {
    for (const status of ["pending", "sent", "applied", "resolved"] as const) {
      let state: State = {
        tag: "ready",
        annotations: records.map((item, index) =>
          index === 0 ? { ...item, status } : item,
        ),
        order: [],
      };
      for (const event of events) {
        const [next, commands] = step(state, event);
        expect(next).toBe(state);
        for (const command of commands) {
          if (command.tag === "Snapshot")
            expect(
              command.annotations.every((item) => item.status === "pending"),
            ).toBe(true);
          if (command.tag === "WriteAnnotation") {
            expect(command.annotation.status).toBe("pending");
            expect({
              ...command.annotation,
              comment: records[0].comment,
            }).toEqual(records[0]);
            state = {
              ...state,
              annotations: state.annotations.map((item) =>
                item.id === command.annotation.id ? command.annotation : item,
              ),
            };
          }
          if (command.tag === "DeleteAnnotation") {
            expect(command.annotation.status).toBe("pending");
            state = {
              ...state,
              annotations: state.annotations.filter(
                (item) => item.id !== command.annotation.id,
              ),
            };
          }
          if (command.tag === "WriteOrder") {
            expect(new Set(command.ids).size).toBe(pending(state).length);
            expect(
              command.ids.every((id) =>
                pending(state).some((item) => item.id === id),
              ),
            ).toBe(true);
            state = { ...state, order: command.ids };
            expect(pending(state).map((item) => item.id)).toEqual([
              ...command.ids,
            ]);
          }
        }
      }
    }
  };
  let seed = 1;
  for (let i = 0; i < 100; i++) {
    let events = Array.from({ length: 40 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return inputs[seed % inputs.length];
    });
    try {
      check(events);
    } catch {
      for (let index = events.length - 1; index >= 0; index--) {
        const smaller = events.filter((_, n) => index !== n);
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
test("idempotentDelete and new pending IDs append after explicit order", () => {
  const state: State = { tag: "ready", annotations: records, order: [id2] };
  expect(pending(state).map((item) => item.id)).toEqual([id2, id1]);
  const [empty, commands] = step(
    { ...state, annotations: [] },
    { tag: "Discard", id: id1 },
  );
  expect(empty.annotations).toEqual([]);
  expect(commands[0].tag).toBe("Snapshot");
});
