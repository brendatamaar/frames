import { snapdom } from "@zumer/snapdom";
/** This asset is loaded only on first annotation capture. */
export async function captureElement(
  element: Element,
): Promise<string | undefined> {
  try {
    const result = await snapdom(element, {
      scale: 1,
      dpr: 1,
      debug: false,
      exclude: ["frames-inspector"],
    });
    const image = await result.toPng();
    return result.warnings.length ? undefined : image.src;
  } catch {
    // The caller explicitly requests native browser fallback when no PNG is returned.
    return undefined;
  }
}
