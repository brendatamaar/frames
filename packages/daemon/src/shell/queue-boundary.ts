import { QueueRequest } from "@frames/protocol/schema";
import type {
  AnnotationComment,
  QueueRequest as Request,
} from "@frames/protocol/types";
import { Schema } from "effect";
import type { Input } from "../core/queue";
export function parseQueueRequest(value: unknown): Request {
  return Schema.decodeUnknownSync(QueueRequest, { onExcessProperty: "error" })(
    value,
  );
}
export function queueInput(
  request: Exclude<Request, { readonly tag: "annotation/resolve" }>,
): Input {
  switch (request.tag) {
    case "queue/list":
      return { tag: "Refresh" };
    case "annotation/edit":
      return {
        tag: "ChangeComment",
        id: request.id,
        comment: request.comment.trim() as AnnotationComment,
      };
    case "annotation/delete":
      return { tag: "Discard", id: request.id };
    case "queue/reorder":
      return { tag: "Order", ids: request.ids };
  }
}
