import { useDrag, useWheel } from "@use-gesture/react";
import { type FormEvent, useRef, useState } from "react";
import type { Frame } from "../core/canvas";
import { parseFrameId, parseRoute, parseWidth } from "./boundary";
import { QueuePanel } from "./queue-panel";
import { useCanvas } from "./store";
import { useFrameLifecycle } from "./use-frame-lifecycle";
import { VariantsPanel } from "./variants-panel";

function LiveFrame({ frame }: { frame: Frame }) {
  const lifecycle = useFrameLifecycle();
  const dispatch = useCanvas((store) => store.dispatch);
  const zoom = useCanvas((store) => store.canvas.camera.zoom);
  const bind = useDrag(
    ({ movement: [dx, dy], first, memo, event }) => {
      event.stopPropagation();
      const start = first ? [frame.x, frame.y] : (memo as number[]);
      dispatch({
        tag: "Move",
        id: frame.id,
        x: start[0] + dx / zoom,
        y: start[1] + dy / zoom,
      });
      return start;
    },
    { filterTaps: true },
  );
  return (
    <section
      ref={lifecycle.section}
      data-frame-state={lifecycle.state.tag}
      className="live-frame"
      aria-label={`${frame.route} at ${frame.width} px`}
      style={{
        width: frame.width,
        transform: `translate(${frame.x}px, ${frame.y}px)`,
      }}
    >
      <div className="frame-header">
        <div className="frame-handle" {...bind()}>
          <span>{frame.route}</span>
          <span className="frame-size">
            {frame.width} × {frame.height}
          </span>
        </div>
        <button
          type="button"
          aria-label={`Remove ${frame.route} at ${frame.width} px`}
          onClick={() => dispatch({ tag: "Remove", id: frame.id })}
        >
          ×
        </button>
      </div>
      {lifecycle.state.tag === "paused" ? (
        <img
          className="frame-snapshot"
          src={lifecycle.state.image}
          width={frame.width}
          height={frame.height}
          alt={`Paused snapshot of ${frame.route} at ${frame.width} px`}
        />
      ) : (
        <iframe
          ref={lifecycle.frame}
          onLoad={lifecycle.onLoad}
          title={`${frame.route} at ${frame.width} px`}
          src={frame.route}
          width={frame.width}
          height={frame.height}
        />
      )}
      {lifecycle.state.tag === "paused" ? (
        <p className="frame-status">Paused · return to view to reload</p>
      ) : null}
      {lifecycle.state.tag === "unavailable" ? (
        <p className="frame-status" role="status">
          {lifecycle.state.reason}
        </p>
      ) : null}
    </section>
  );
}
export function App() {
  const { canvas, dispatch } = useCanvas();
  const [route, setRoute] = useState("/");
  const [width, setWidth] = useState("1440");
  const [error, setError] = useState("");
  const workspace = useRef<HTMLDivElement>(null);
  const bindPan = useDrag(
    ({ delta: [dx, dy], event }) => {
      if (event.target === event.currentTarget)
        dispatch({ tag: "Pan", dx, dy });
    },
    { filterTaps: true },
  );
  useWheel(
    ({ delta: [, dy], event }) => {
      event.preventDefault();
      const box = workspace.current?.getBoundingClientRect();
      if (box)
        dispatch({
          tag: "Zoom",
          factor: Math.exp(-dy * 0.002),
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        });
    },
    { target: workspace, eventOptions: { passive: false } },
  );
  function add(event: FormEvent) {
    event.preventDefault();
    try {
      dispatch({
        tag: "Add",
        id: parseFrameId(
          Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) =>
            value.toString(16).padStart(2, "0"),
          ).join(""),
        ),
        route: parseRoute(route),
        width: parseWidth(width),
      });
      setError("");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not add frame",
      );
    }
  }
  const zoom = (factor: number) =>
    dispatch({
      tag: "Zoom",
      factor,
      x: (workspace.current?.clientWidth ?? 0) / 2,
      y: (workspace.current?.clientHeight ?? 0) / 2,
    });
  return (
    <main className="h-screen flex flex-col bg-slate-100 text-slate-900">
      <header className="toolbar flex flex-wrap items-center gap-4 border-b border-slate-200 bg-white px-5 py-3">
        <h1 className="text-xl font-semibold tracking-tight">Frames</h1>
        <form onSubmit={add} className="flex flex-wrap items-center gap-2">
          <label>
            Route{" "}
            <input
              aria-label="Route"
              value={route}
              onChange={(event) => setRoute(event.target.value)}
              placeholder="/dashboard"
            />
          </label>
          <label>
            Width{" "}
            <select
              aria-label="Viewport width"
              value={width}
              onChange={(event) => setWidth(event.target.value)}
            >
              <option value="390">390 px · Mobile</option>
              <option value="768">768 px · Tablet</option>
              <option value="1440">1440 px · Desktop</option>
            </select>
          </label>
          <button type="submit" className="primary">
            Add frame
          </button>
        </form>
        <fieldset
          className="flex items-center gap-2"
          aria-label="Canvas controls"
        >
          <button type="button" onClick={() => dispatch({ tag: "Arrange" })}>
            Arrange
          </button>
          <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">
            −
          </button>
          <output aria-label="Zoom level">
            {Math.round(canvas.camera.zoom * 100)}%
          </output>
          <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">
            +
          </button>
          <button
            type="button"
            onClick={() => dispatch({ tag: "ResetCamera" })}
          >
            Reset view
          </button>
        </fieldset>
        <p className="text-sm text-slate-500">
          Drag the background to pan · Wheel to zoom · Drag a frame header to
          move
        </p>
      </header>
      {error && (
        <p role="alert" className="bg-red-50 px-5 py-2 text-red-700">
          {error}
        </p>
      )}
      <VariantsPanel />
      <div className="flex flex-1 min-h-0">
        <div
          ref={workspace}
          className="workspace flex-1 relative overflow-hidden"
          data-testid="workspace"
        >
          <div className="pan-surface" {...bindPan()} />
          {canvas.frames.length === 0 && (
            <div className="empty-state pointer-events-none">
              <p className="text-2xl font-semibold">
                Your app, across every viewport.
              </p>
              <p className="mt-2 text-slate-500">
                Add a route above to start a live frame.
              </p>
            </div>
          )}
          <div
            className="camera"
            data-testid="camera"
            style={{
              transform: `translate(${canvas.camera.x}px, ${canvas.camera.y}px) scale(${canvas.camera.zoom})`,
            }}
          >
            {canvas.frames.map((frame) => (
              <LiveFrame key={frame.id} frame={frame} />
            ))}
          </div>
        </div>
        <QueuePanel />
      </div>
    </main>
  );
}
