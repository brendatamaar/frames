import { CreateAnnotation } from "@frames/protocol/schema";
import type { CreateAnnotationInput } from "@frames/protocol/types";
import { Schema } from "effect";
export const annotationId = (value: string) => {
  if (!/^ann_[a-f0-9]{32}$/.test(value))
    throw new Error("Invalid annotation ID");
  return value as CreateAnnotationInput["id"];
};
export function parseCreate(value: unknown) {
  const draft = Schema.decodeUnknownSync(CreateAnnotation, {
    onExcessProperty: "error",
  })(value);
  annotationId(draft.id);
  if (!draft.comment.trim() || draft.comment.length > 10000)
    throw new Error("Comment must contain 1 to 10,000 characters");
  if (
    draft.route.length > 2048 ||
    Array.from(draft.route).some(
      (character) =>
        character.charCodeAt(0) < 33 || character.charCodeAt(0) === 127,
    ) ||
    !draft.route.startsWith("/") ||
    draft.route.startsWith("//") ||
    draft.route.includes("\\")
  )
    throw new Error("Invalid route");
  const route = new URL(draft.route, "http://frames.invalid");
  if (
    route.origin !== "http://frames.invalid" ||
    route.pathname.startsWith("/__frames")
  )
    throw new Error("Reserved route");
  if (new Date(draft.createdAt).toISOString() !== draft.createdAt)
    throw new Error("Expected ISO timestamp");
  if (
    ![draft.viewport.width, draft.viewport.height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 8192,
    )
  )
    throw new Error("Invalid viewport");
  const { target } = draft;
  if (
    !target.selector ||
    target.selector.length > 2048 ||
    target.html.length > 4096 ||
    Object.entries(target.styles).length > 64 ||
    Object.entries(target.styles).some(
      ([key, text]) => key.length > 256 || text.length > 2048,
    )
  )
    throw new Error("Context exceeds capture limits");
  if (
    !Object.values(target.box).every(
      (n) => Number.isFinite(n) && Math.abs(n) <= 1e7,
    ) ||
    target.box.w <= 0 ||
    target.box.h <= 0 ||
    target.box.w > 8192 ||
    target.box.h > 8192
  )
    throw new Error("Invalid element geometry");
  if (
    target.source &&
    (!target.source.file ||
      target.source.file.length > 2048 ||
      target.source.file.startsWith("/") ||
      /[\\\0]/.test(target.source.file) ||
      /^[A-Za-z]:/.test(target.source.file) ||
      target.source.file
        .split("/")
        .some((part) => !part || [".", "..", "node_modules"].includes(part)) ||
      ![target.source.line, target.source.column].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      ))
  )
    throw new Error("Invalid source location");
  return draft;
}
export function parsePng(data: string): Uint8Array<ArrayBuffer> {
  const prefix = "data:image/png;base64,";
  if (!data.startsWith(prefix) || data.length > 12 * 1024 * 1024)
    throw new Error("Screenshot must be a bounded PNG data URL");
  const encoded = data.slice(prefix.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw new Error("Invalid PNG encoding");
  const bytes = Buffer.from(encoded, "base64");
  if (
    bytes.toString("base64") !== encoded ||
    bytes.length < 33 ||
    bytes.length > 8 * 1024 * 1024 ||
    !bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    throw new Error("Invalid PNG");
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (
    !width ||
    !height ||
    width > 8192 ||
    height > 8192 ||
    width * height > 16_777_216
  )
    throw new Error("PNG dimensions exceed capture limits");
  return new Uint8Array(bytes);
}
