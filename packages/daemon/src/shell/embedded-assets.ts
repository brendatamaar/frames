/** Replaced by Bun's compile-time define; ordinary source builds use disk assets. */
export interface EmbeddedAssets {
  readonly inspector: string;
  readonly canvas: readonly (readonly [string, string, string])[];
}
declare const FRAMES_EMBEDDED_ASSETS: EmbeddedAssets;
export const embeddedAssets =
  typeof FRAMES_EMBEDDED_ASSETS === "undefined"
    ? undefined
    : FRAMES_EMBEDDED_ASSETS;
