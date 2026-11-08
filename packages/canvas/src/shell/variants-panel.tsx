import { decodeVariantResponse } from "@frames/protocol/schema";
import type { VariantRequest, VariantView } from "@frames/protocol/types";
import { useEffect, useRef, useState } from "react";
import { parseCommand } from "./variant-boundary";
export function VariantsPanel() {
  const [variants, setVariants] = useState<readonly VariantView[]>([]),
    [connected, setConnected] = useState(false),
    [error, setError] = useState("");
  const socket = useRef<WebSocket | undefined>(undefined);
  useEffect(() => {
    let disposed = false,
      retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      const url = new URL("/__frames/variants", location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const connection = new WebSocket(url);
      socket.current = connection;
      connection.onopen = () => {
        if (!disposed) {
          setConnected(true);
          setError("");
        }
      };
      connection.onmessage = (event) => {
        if (disposed) return;
        try {
          const value = decodeVariantResponse(JSON.parse(String(event.data)));
          if (value.tag === "variants/error") setError(value.message);
          else setVariants(value.variants);
        } catch {
          setError("Invalid variant response; reconnecting");
          connection.close(1002);
        }
      };
      connection.onerror = () => connection.close();
      connection.onclose = () => {
        if (!disposed) {
          setConnected(false);
          retry = setTimeout(open, 1000);
        }
      };
    };
    open();
    return () => {
      disposed = true;
      if (retry !== undefined) clearTimeout(retry);
      socket.current?.close();
      socket.current = undefined;
    };
  }, []);
  const request = (value: VariantRequest) => {
    if (socket.current?.readyState === WebSocket.OPEN) {
      setError("");
      socket.current.send(JSON.stringify(value));
    }
  };
  return (
    <section className="variants-panel" aria-label="Agent variants">
      <h2>Agent variants</h2>
      <p>
        Each candidate gets a disposable worktree. Pick applies its changes to
        the clean original project; discard deletes the candidate.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const data = new FormData(event.currentTarget);
            request({
              tag: "variant/create",
              label: String(data.get("label")),
              dev: parseCommand(String(data.get("dev"))),
              agent: parseCommand(String(data.get("agent"))),
            });
          } catch (failure) {
            setError(
              failure instanceof Error ? failure.message : "Invalid commands",
            );
          }
        }}
      >
        <label>
          Variant name <input name="label" maxLength={80} required />
        </label>
        <label>
          Dev server command{" "}
          <input
            name="dev"
            placeholder="bun run dev -- --host 127.0.0.1 --port {port}"
            required
          />
        </label>
        <label>
          Headless agent command{" "}
          <input
            name="agent"
            placeholder="your-agent its-headless-arguments"
            required
          />
        </label>
        <button type="submit" disabled={!connected}>
          Start variant
        </button>
      </form>
      {!connected ? <p role="status">Connecting to variants…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="variant-previews">
        {variants.map((variant) => (
          <article key={variant.id} aria-label={`Variant ${variant.label}`}>
            <h3>
              {variant.label} · {variant.tag}
            </h3>
            {variant.tag === "failed" ? (
              <p role="alert">{variant.reason}</p>
            ) : null}
            {variant.tag === "ready" || variant.tag === "running" ? (
              <iframe
                key={`${variant.id}:${variant.tag}`}
                title={`Variant ${variant.label}`}
                src={(() => {
                  const url = new URL(variant.origin);
                  url.hostname = location.hostname;
                  return url.href;
                })()}
              />
            ) : null}
            <button
              type="button"
              disabled={!connected || variant.tag !== "ready"}
              onClick={() => request({ tag: "variant/pick", id: variant.id })}
            >
              Pick variant
            </button>
            <button
              type="button"
              disabled={!connected}
              onClick={() =>
                request({ tag: "variant/discard", id: variant.id })
              }
            >
              Discard variant
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
