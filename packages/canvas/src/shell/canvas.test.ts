import { expect, test } from "bun:test";
import { type Input, initial, step } from "../core/canvas";
import { parseFrameId, parseRoute, parseWidth } from "./boundary";

const ids = [parseFrameId("one"), parseFrameId("two")];
const route = parseRoute("/dashboard");
const domain: Input[] = [
  ...ids.flatMap((id): Input[] => [
    { tag: "Add", id, route, width: 390 },
    { tag: "Remove", id },
    { tag: "Move", id, x: 100, y: -30 },
  ]),
  { tag: "Pan", dx: 25, dy: -50 },
  { tag: "Pan", dx: Infinity, dy: NaN },
  { tag: "Zoom", factor: 10, x: 80, y: 90 },
  { tag: "Zoom", factor: 0.01, x: 80, y: 90 },
  { tag: "Zoom", factor: Infinity, x: 80, y: 90 },
  { tag: "Arrange" },
  { tag: "ResetCamera" },
];
function check(inputs: readonly Input[]) {
  let state = initial;
  for (const input of inputs) {
    const before = state;
    [state] = step(state, input);
    expect(new Set(state.frames.map((frame) => frame.id)).size).toBe(
      state.frames.length,
    );
    expect(state.camera.zoom).toBeGreaterThanOrEqual(0.1);
    expect(state.camera.zoom).toBeLessThanOrEqual(2);
    for (const value of [
      state.camera.x,
      state.camera.y,
      ...state.frames.flatMap((frame) => [frame.x, frame.y]),
    ])
      expect(Number.isFinite(value)).toBe(true);
    for (const frame of state.frames)
      expect([390, 768, 1440]).toContain(frame.width);
    if (
      input.tag === "Remove" &&
      !before.frames.some((frame) => frame.id === input.id)
    )
      expect(state).toBe(before);
  }
}
test("generated uniqueFrames, finiteGeometry, presetWidths, unknownRemovalQuiet with shrinking", () => {
  let seed = 10;
  for (let round = 0; round < 200; round++) {
    let inputs = Array.from({ length: 60 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return domain[seed % domain.length];
    });
    try {
      check(inputs);
    } catch {
      for (let i = inputs.length - 1; i >= 0; i--) {
        const smaller = inputs.filter((_, index) => i !== index);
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
test("anchorStable when zooming and bounded at limits", () => {
  for (const factor of [0.01, 0.5, 1, 1.5, 10]) {
    const [next] = step(initial, { tag: "Zoom", factor, x: 500, y: 200 });
    expect((500 - next.camera.x) / next.camera.zoom).toBeCloseTo(
      (500 - initial.camera.x) / initial.camera.zoom,
    );
    expect((200 - next.camera.y) / next.camera.zoom).toBeCloseTo(
      (200 - initial.camera.y) / initial.camera.zoom,
    );
  }
});
test("routeIsolation and preset boundaries round trip and reject malformed inputs", () => {
  for (const value of ["/", "/dashboard?tab=one#card", "/nested/../route"]) {
    const route = parseRoute(value);
    expect(parseRoute(route)).toBe(route);
    expect(new URL(route, "http://frames.invalid").origin).toBe(
      "http://frames.invalid",
    );
  }
  for (const value of [
    "",
    "https://evil.test",
    "//evil.test",
    "/\\evil.test",
    "/__frames/canvas",
    "/../__frames/auth",
    "/has space",
    "/\npath",
  ])
    expect(() => parseRoute(value)).toThrow();
  for (const width of [390, 768, 1440] as const)
    expect(parseWidth(String(width))).toBe(width);
  for (const width of [0, 400, NaN, "wrong"])
    expect(() => parseWidth(width)).toThrow();
});
