import { expect, test } from "bun:test";

test("queue boundaries agree with protocol schemas and reject malformed messages", async () => {
  const { QueueRequest, decodeQueueResponse } = await import(
    "@frames/protocol/schema"
  );
  const { Schema } = await import("effect");
  const { parseAnnotationId, parseComment, wireRequest } = await import(
    "../../canvas/src/shell/queue-boundary"
  );
  const annotationId = parseAnnotationId(`ann_${"a".repeat(32)}`);
  const operations: import("../../canvas/src/core/queue").Operation[] = [
    { tag: "Refresh" },
    {
      tag: "ChangeComment",
      id: annotationId,
      comment: parseComment(" Updated "),
    },
    { tag: "Discard", id: annotationId },
    { tag: "Order", ids: [annotationId] },
  ];
  for (const operation of operations) {
    const value = wireRequest(
      operation,
      "q_1_0" as import("../../canvas/src/core/queue").RequestId,
    );
    expect(
      Schema.decodeUnknownSync(QueueRequest)(JSON.parse(JSON.stringify(value))),
    ).toEqual(value);
  }
  for (const comment of ["", " ", "x".repeat(10001), null, 1])
    expect(() => parseComment(comment)).toThrow();
  for (const badId of ["../escape", "ann_01", ""])
    expect(() => parseAnnotationId(badId)).toThrow();
  for (const value of [
    {},
    { tag: "queue/changed", extra: true },
    { tag: "queue/snapshot", requestId: "wrong", annotations: [] },
    { tag: "queue/error", message: 12 },
  ])
    expect(() => decodeQueueResponse(value)).toThrow();
});
