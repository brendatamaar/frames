import type { CreateAnnotationInput } from "@frames/protocol/types";
import { Context, Data, Effect, Layer } from "effect";
import { chromium } from "playwright-core";
import { parsePng } from "./annotation-boundary";
import { authCookie, readCredential } from "./connection-boundary";
export class CaptureError extends Data.TaggedError("CaptureError")<{
  readonly reason: string;
}> {}
export interface BrowserCaptureRequest {
  readonly origin: string;
  readonly draft: CreateAnnotationInput;
  readonly headers: Readonly<Record<string, string>>;
}
export class BrowserCaptureService extends Context.Service<
  BrowserCaptureService,
  {
    readonly capture: (
      request: BrowserCaptureRequest,
    ) => Effect.Effect<Uint8Array<ArrayBuffer>, CaptureError>;
  }
>()("frames/BrowserCaptureService") {}
export const browserCaptureLayer = (executablePath: string | undefined) =>
  Layer.succeed(BrowserCaptureService, {
    capture: ({ origin, draft, headers }) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (!executablePath)
            return yield* Effect.fail(
              new CaptureError({
                reason:
                  "In-page capture needs browser fallback; set FRAMES_BROWSER to a local Chromium executable",
              }),
            );
          const browser = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () =>
                chromium.launch({
                  executablePath,
                  headless: true,
                  timeout: 10000,
                  args: [
                    "--disable-background-networking",
                    "--disable-extensions",
                    "--disable-sync",
                  ],
                }),
              catch: () =>
                new CaptureError({
                  reason:
                    "Could not launch screenshot browser; check FRAMES_BROWSER",
                }),
            }),
            (browser) => Effect.promise(() => browser.close()),
          );
          return yield* Effect.tryPromise({
            try: async () => {
              const context = await browser.newContext({
                viewport: draft.viewport,
                deviceScaleFactor: 1,
              });
              if (headers.authorization)
                throw new Error(
                  "Browser fallback cannot safely replay application Authorization headers",
                );
              const cookies = (headers.cookie ?? "")
                .split(";")
                .map((cookie) => cookie.trim())
                .filter(Boolean)
                .map((cookie) => {
                  const split = cookie.indexOf("=");
                  return {
                    name: cookie.slice(0, split),
                    value: cookie.slice(split + 1),
                    url: origin,
                    httpOnly: cookie.slice(0, split) === authCookie,
                    sameSite: "Strict" as const,
                  };
                })
                .filter((cookie) => cookie.name && cookie.name !== authCookie);
              const credential = readCredential(new Headers(headers));
              if (credential)
                cookies.push({
                  name: authCookie,
                  value: credential,
                  url: origin,
                  httpOnly: true,
                  sameSite: "Strict",
                });
              await context.addCookies(cookies);
              const page = await context.newPage();
              await page.goto(new URL(draft.route, origin).href, {
                waitUntil: "networkidle",
                timeout: 15000,
              });
              await page.evaluate(() => document.fonts.ready);
              const target = page.locator(draft.target.selector);
              if ((await target.count()) !== 1)
                throw new Error("Ambiguous screenshot target");
              const stateful = await target.evaluate(
                (element) =>
                  element.matches(
                    "input,textarea,select,canvas,video,iframe",
                  ) ||
                  element.querySelector(
                    "input,textarea,select,canvas,video,iframe",
                  ) !== null ||
                  element
                    .getAnimations({ subtree: true })
                    .some((animation) => animation.playState === "running"),
              );
              if (stateful)
                throw new Error("Stateful targets require in-page capture");
              const actual = await target.evaluate((element, keys) => {
                const rect = element.getBoundingClientRect();
                const html = element.outerHTML.trim();
                return {
                  html: html.length > 4096 ? `${html.slice(0, 4095)}…` : html,
                  w: rect.width,
                  h: rect.height,
                  styles: Object.fromEntries(
                    keys.map((key) => [
                      key,
                      getComputedStyle(element).getPropertyValue(key),
                    ]),
                  ),
                };
              }, Object.keys(draft.target.styles));
              if (
                actual.html !== draft.target.html ||
                Math.abs(actual.w - draft.target.box.w) > 1 ||
                Math.abs(actual.h - draft.target.box.h) > 1 ||
                Object.entries(draft.target.styles).some(
                  ([key, value]) => actual.styles[key] !== value,
                )
              )
                throw new Error("App state differs from selection");
              await page.locator("frames-inspector").evaluateAll((elements) => {
                for (const element of elements) element.remove();
              });
              const png = await target.screenshot({
                type: "png",
                animations: "disabled",
                timeout: 10000,
              });
              return parsePng(
                `data:image/png;base64,${png.toString("base64")}`,
              );
            },
            catch: () =>
              new CaptureError({
                reason:
                  "Browser capture could not reproduce the selected element; retry in-page capture or select a smaller element",
              }),
          });
        }),
      ),
  });
