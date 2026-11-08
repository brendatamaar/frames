import { useEffect, useRef, useState } from "react";
import { initial, type Operation } from "../core/queue";
import { parseAnnotationId, parseComment } from "./queue-boundary";
import { createQueueClient } from "./queue-client";
export function QueuePanel() {
  const [state, setState] = useState(initial);
  const client = useRef<ReturnType<typeof createQueueClient> | undefined>(
    undefined,
  );
  useEffect(() => {
    let active = true;
    const url = new URL("/__frames/queue", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const connection = createQueueClient(url.href, (next) => {
      if (active) setState(next);
    });
    client.current = connection;
    return () => {
      active = false;
      connection.dispose();
      client.current = undefined;
    };
  }, []);
  const enabled = state.tag === "ready" || state.tag === "rejected";
  const request = (operation: Operation) => client.current?.request(operation);
  const reorder = (index: number, direction: number) => {
    const ids = state.annotations.map((annotation) => annotation.id);
    const other = index + direction;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other], ids[index]];
    request({ tag: "Order", ids });
  };
  return (
    <aside className="queue-panel" aria-label="Pending annotations">
      <div className="queue-heading">
        <h2>Pending annotations</h2>
        <span>{state.annotations.length}</span>
      </div>
      {state.tag === "offline" || state.tag === "rejected" ? (
        <p role="alert" className="queue-error">
          {state.reason}
        </p>
      ) : null}
      {state.tag === "idle" ||
      state.tag === "connecting" ||
      state.tag === "loading" ? (
        <p role="status">Connecting to the queue…</p>
      ) : null}
      {enabled && state.annotations.length === 0 ? (
        <p className="queue-empty">
          Select an element in a frame and save a comment to add it here.
        </p>
      ) : null}
      <ol className="queue-list">
        {state.annotations.map((annotation, index) => (
          <li key={annotation.id} data-annotation-id={annotation.id}>
            <article aria-label={`Annotation ${index + 1}`}>
              <p className="queue-route">
                {annotation.route} · {annotation.viewport.width} px
              </p>
              <img
                src={`/__frames/shots/${annotation.id}.png`}
                alt="Captured element"
              />
              <form
                key={`${annotation.id}:${annotation.comment}`}
                onSubmit={(event) => {
                  event.preventDefault();
                  try {
                    request({
                      tag: "ChangeComment",
                      id: annotation.id,
                      comment: parseComment(
                        new FormData(event.currentTarget).get("comment"),
                      ),
                    });
                  } catch (error) {
                    client.current?.error(
                      error instanceof Error
                        ? error.message
                        : "Invalid comment",
                    );
                  }
                }}
              >
                <label>
                  Annotation comment
                  <textarea
                    name="comment"
                    defaultValue={annotation.comment}
                    maxLength={10000}
                    required
                    disabled={!enabled}
                  />
                </label>
                <button type="submit" disabled={!enabled}>
                  Save comment
                </button>
              </form>
              <p className="queue-source">
                {annotation.target.source
                  ? `${annotation.target.source.file}:${annotation.target.source.line}`
                  : "Source unavailable"}
              </p>
              <details>
                <summary>Element context</summary>
                <pre>{JSON.stringify(annotation.target, null, 2)}</pre>
              </details>
              <div className="queue-actions">
                <button
                  type="button"
                  disabled={!enabled || index === 0}
                  onClick={() => reorder(index, -1)}
                  aria-label="Move annotation up"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={!enabled || index === state.annotations.length - 1}
                  onClick={() => reorder(index, 1)}
                  aria-label="Move annotation down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={!enabled}
                  onClick={() => request({ tag: "Discard", id: annotation.id })}
                >
                  Delete annotation
                </button>
              </div>
            </article>
          </li>
        ))}
      </ol>
      <section aria-label="Annotation history">
        <h2>Sent and completed</h2>
        {state.history.length === 0 ? (
          <p>No delivered annotations yet.</p>
        ) : null}
        <ol className="queue-list">
          {state.history.map((annotation) => (
            <li key={annotation.id} data-annotation-id={annotation.id}>
              <article>
                <p>
                  {annotation.status} · {annotation.route}
                </p>
                <p>{annotation.comment}</p>
                <img
                  src={`/__frames/shots/${annotation.id}.png`}
                  alt="Captured element"
                />
                {annotation.replies.map((reply) => (
                  <p key={reply.id}>Agent: {reply.comment}</p>
                ))}
                {annotation.status === "applied" ? (
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() =>
                      request({
                        tag: "Resolve",
                        id: parseAnnotationId(annotation.id),
                      })
                    }
                  >
                    Resolve annotation
                  </button>
                ) : null}
              </article>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}
