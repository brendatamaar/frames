import type { CreateAnnotationInput } from "@frames/protocol/types";
import { Effect } from "effect";
import { annotationForDraft, step } from "../core/annotation-policy";
import { parseCreate, parsePng } from "./annotation-boundary";
import { AnnotationStore } from "./annotation-store";
import { BrowserCaptureService } from "./browser-capture";
export type AnnotationHandler = (
  request: Request,
  localOrigin: string,
) => Promise<Response>;
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
export const annotationHandler = Effect.gen(function* () {
  const store = yield* AnnotationStore;
  const browser = yield* BrowserCaptureService;
  return async (request: Request, localOrigin: string) => {
    if (request.method !== "POST")
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "POST" },
      });
    const origin = new URL(request.url).origin;
    if (request.headers.get("origin") !== origin)
      return json({ error: "Same-origin submission required" }, 403);
    let draft: CreateAnnotationInput;
    try {
      if (
        request.headers.get("content-type")?.split(";", 1)[0] !==
        "application/json"
      )
        return json({ error: "Expected JSON" }, 415);
      const reader = request.body?.getReader();
      if (!reader) return json({ error: "Missing request body" }, 400);
      const decoder = new TextDecoder();
      let body = "",
        size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 13 * 1024 * 1024) {
            await reader.cancel();
            return json({ error: "Capture request too large" }, 413);
          }
          body += decoder.decode(chunk.value, { stream: true });
        }
        body += decoder.decode();
      } finally {
        reader.releaseLock();
      }
      draft = parseCreate(JSON.parse(body));
    } catch {
      return json({ error: "Invalid annotation capture input" }, 400);
    }
    return Effect.runPromise(
      Effect.gen(function* () {
        let png: Uint8Array<ArrayBuffer>;
        if (draft.screenshotData !== undefined) {
          try {
            png = parsePng(draft.screenshotData);
          } catch {
            return json({ error: "Invalid PNG screenshot" }, 400);
          }
        } else {
          const existing = yield* store.get(draft.id);
          if (existing) {
            const command = step(
              { tag: "ready" },
              {
                tag: "Propose",
                annotation: annotationForDraft(draft),
                existing,
                sameImage: true,
              },
            )[1][0];
            return command.tag === "ReturnExisting"
              ? json({ id: existing.id })
              : json(
                  { error: "Annotation ID already has different content" },
                  409,
                );
          }
          const headers: Record<string, string> = {};
          for (const key of ["cookie", "authorization", "x-frames-token"]) {
            const value = request.headers.get(key);
            if (value !== null) headers[key] = value;
          }
          png = yield* browser.capture({ origin: localOrigin, draft, headers });
        }
        const annotation = yield* store.create(draft, png);
        return json({ id: annotation.id }, 201);
      }).pipe(
        Effect.catchTag("StoreError", (error) =>
          Effect.succeed(
            json({ error: error.reason }, error.conflict ? 409 : 500),
          ),
        ),
        Effect.catchTag("CaptureError", (error) =>
          Effect.succeed(json({ error: error.reason }, 422)),
        ),
      ),
      { signal: request.signal },
    ).catch((error: unknown) => {
      if (request.signal.aborted)
        return json({ error: "Annotation request cancelled" }, 499);
      throw error;
    });
  };
});
