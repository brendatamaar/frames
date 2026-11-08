import type {
  AnnotationComment,
  CreateAnnotationInput,
  QueueRequest,
} from "@frames/protocol/types";
import type { Operation, RequestId } from "../core/queue";
export function parseComment(value: unknown): AnnotationComment {
  if (typeof value !== "string" || !value.trim() || value.length > 10000)
    throw new Error("Enter a comment of 1 to 10,000 characters");
  return value.trim() as AnnotationComment;
}
export function parseAnnotationId(value: string): CreateAnnotationInput["id"] {
  if (!/^ann_[a-f0-9]{32}$/.test(value))
    throw new Error("Invalid annotation ID");
  return value as CreateAnnotationInput["id"];
}
export function wireRequest(
  operation: Operation,
  requestId: RequestId,
): QueueRequest {
  switch (operation.tag) {
    case "Refresh":
      return { tag: "queue/list", requestId };
    case "ChangeComment":
      return {
        tag: "annotation/edit",
        requestId,
        id: operation.id,
        comment: operation.comment,
      };
    case "Resolve":
      return { tag: "annotation/resolve", requestId, id: operation.id };
    case "Discard":
      return { tag: "annotation/delete", requestId, id: operation.id };
    case "Order":
      return { tag: "queue/reorder", requestId, ids: operation.ids };
  }
}
