import type { CreateAnnotationInput } from "@frames/protocol/types";
import type { TargetSnapshot } from "../core/inspection";
import type { Draft } from "../core/submission";
export function makeDraft(
  id: string,
  createdAt: string,
  comment: string,
  route: string,
  viewport: CreateAnnotationInput["viewport"],
  target: TargetSnapshot,
): Draft {
  if (!/^ann_[a-f0-9]{32}$/.test(id)) throw new Error("Invalid annotation ID");
  if (!comment.trim() || comment.length > 10000)
    throw new Error("Enter a comment of 1 to 10,000 characters");
  if (
    !route.startsWith("/") ||
    route.startsWith("//") ||
    route.startsWith("/__frames") ||
    route.includes("\\")
  )
    throw new Error("Invalid app route");
  if (
    ![viewport.width, viewport.height].every(
      (value) => Number.isSafeInteger(value) && value > 0 && value <= 8192,
    )
  )
    throw new Error("Invalid viewport");
  if (Number.isNaN(Date.parse(createdAt)))
    throw new Error("Invalid annotation timestamp");
  return {
    version: 1,
    id: id as Draft["id"],
    createdAt,
    comment: comment.trim(),
    route,
    viewport,
    target: {
      selector: target.selector,
      html: target.context.html,
      styles: target.styles,
      box: target.box,
      ...(target.context.tag === "stamped"
        ? { source: target.context.source }
        : {}),
    },
  };
}
export function savedId(value: unknown, expected: string): string {
  if (
    value === null ||
    typeof value !== "object" ||
    !("id" in value) ||
    value.id !== expected
  )
    throw new Error("Unexpected annotation response");
  return expected;
}
