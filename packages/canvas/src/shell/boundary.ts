import type { FrameId, PresetWidth, Route } from "../core/canvas";
export function parseRoute(value: unknown): Route {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\s]/.test(value) ||
    Array.from(value).some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    throw new Error("Enter a route beginning with /, such as /dashboard");
  const url = new URL(value, "http://frames.invalid");
  if (
    url.origin !== "http://frames.invalid" ||
    url.pathname.startsWith("/__frames")
  )
    throw new Error("The /__frames path is reserved for Frames");
  return `${url.pathname}${url.search}${url.hash}` as Route;
}
export function parseWidth(value: unknown): PresetWidth {
  const width = typeof value === "string" ? Number(value) : value;
  if (width !== 390 && width !== 768 && width !== 1440)
    throw new Error("Choose 390, 768 or 1440 px");
  return width;
}
export function parseFrameId(value: unknown): FrameId {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value))
    throw new Error("Invalid frame ID");
  return value as FrameId;
}
