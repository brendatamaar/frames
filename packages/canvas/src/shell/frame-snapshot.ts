import { type Snapshot, snapshot } from "../core/frame-lifecycle";

interface CaptureAsset {
  readonly captureElement: (element: Element) => Promise<string | undefined>;
}
export async function captureFrame(
  frame: HTMLIFrameElement,
): Promise<Snapshot> {
  const document = frame.contentDocument,
    view = frame.contentWindow;
  if (!document?.documentElement || !view)
    throw new Error("Frame document is unavailable");
  const path = "/__frames/canvas/capture.js";
  const module: CaptureAsset = await import(/* @vite-ignore */ path);
  const source = await module.captureElement(document.documentElement);
  if (!source) throw new Error("Frame capture is unavailable; keeping it live");
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = window.document.createElement("canvas");
  canvas.width = Number(frame.width);
  canvas.height = Number(frame.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Frame snapshot canvas is unavailable");
  context.drawImage(image, -view.scrollX, -view.scrollY);
  return snapshot(canvas.toDataURL("image/png"));
}
