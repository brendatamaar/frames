import { Context, Effect } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import type { ProxyOptions } from "./proxy-service";

class ListenerOrigin extends Context.Service<
  ListenerOrigin,
  { readonly origin: string }
>()("frames/ListenerOrigin") {}
export type ReservedHandler = (
  request: Request,
  origin: string,
) => Promise<Response>;
export const reservedHttp = (options: ProxyOptions) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const routes = HttpRouter.use((router) =>
        router.add(
          "*",
          "/__frames/*",
          Effect.gen(function* () {
            const { origin } = yield* ListenerOrigin;
            return yield* HttpEffect.fromWebHandler(async (request) => {
              const path = new URL(request.url).pathname;
              if (path === "/__frames/status" && options.queue)
                return options.queue.sent(request);
              if (path === "/__frames/mcp" && options.mcpHandler)
                return options.mcpHandler(request);
              if (path === "/__frames/annotations" && options.annotationHandler)
                return options.annotationHandler(request, origin);
              const shot = path.match(
                /^\/__frames\/shots\/(ann_[a-f0-9]{32})\.png$/,
              )?.[1];
              if (shot && options.queue)
                return options.queue.shot(request, shot);
              if (
                (path === "/__frames/queue" && options.queue) ||
                (path === "/__frames/variants" && options.variants)
              )
                return request.headers.get("origin") ===
                  new URL(request.url).origin
                  ? new Response("WebSocket required", { status: 426 })
                  : new Response("Forbidden origin", { status: 403 });
              if (path === "/__frames/canvas" && options.canvasAssets)
                return new Response(null, {
                  status: 308,
                  headers: { location: "/__frames/canvas/" },
                });
              const asset = options.canvasAssets?.get(path);
              if (
                asset ||
                (path === "/__frames/inspector.js" &&
                  options.inspectorScript !== undefined)
              ) {
                if (request.method !== "GET" && request.method !== "HEAD")
                  return new Response("Method not allowed", {
                    status: 405,
                    headers: { allow: "GET, HEAD" },
                  });
                return new Response(
                  request.method === "HEAD"
                    ? null
                    : asset
                      ? asset.bytes
                      : options.inspectorScript,
                  {
                    headers: {
                      "content-type":
                        asset?.contentType ?? "text/javascript; charset=utf-8",
                      "cache-control": "no-store",
                      "x-content-type-options": "nosniff",
                    },
                  },
                );
              }
              return new Response("Not found", { status: 404 });
            });
          }),
        ),
      );
      const application = HttpRouter.toWebHandler(routes, {
        disableLogger: true,
      });
      return {
        handle: ((request, origin) =>
          application.handler(
            request,
            Context.make(ListenerOrigin, { origin }),
          )) satisfies ReservedHandler,
        dispose: application.dispose,
      };
    }),
    (application) => Effect.promise(application.dispose),
  );
