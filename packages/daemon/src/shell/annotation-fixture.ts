import { parseCreate } from "./annotation-boundary";
export const pngData =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
export const sampleDraft = () =>
  parseCreate({
    version: 1,
    id: `ann_${"a".repeat(32)}`,
    comment: "Adjust spacing",
    route: "/",
    viewport: { width: 390, height: 900 },
    target: {
      selector: "#target",
      html: '<button id="target">Hello</button>',
      styles: {},
      box: { x: 1, y: 2, w: 30, h: 40 },
    },
    createdAt: "2026-11-08T00:00:00.000Z",
    screenshotData: pngData,
  });
