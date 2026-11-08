import { useEffect, useRef, useState } from "react";
import { type Input, initial, step } from "../core/frame-lifecycle";
import { captureFrame } from "./frame-snapshot";
export function useFrameLifecycle() {
  const section = useRef<HTMLElement>(null),
    frame = useRef<HTMLIFrameElement>(null),
    loaded = useRef<() => void>(() => {});
  const [state, publish] = useState(initial);
  useEffect(() => {
    let current = initial,
      disposed = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const dispatch = (input: Input) => {
      const [next, commands] = step(current, input);
      current = next;
      if (!disposed) publish(next);
      for (const command of commands) {
        const element = frame.current;
        if (!element) {
          dispatch({
            tag: "Failed",
            attempt: command.attempt,
            reason: "Frame is unavailable; keeping it live",
          });
          continue;
        }
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_done, fail) => {
          timer = setTimeout(
            () => fail(new Error("Frame capture timed out; keeping it live")),
            5000,
          );
          timers.add(timer);
        });
        void Promise.race([captureFrame(element), timeout])
          .then(
            (image) =>
              dispatch({ tag: "Captured", attempt: command.attempt, image }),
            () =>
              dispatch({
                tag: "Failed",
                attempt: command.attempt,
                reason: "Snapshot unavailable; keeping this frame live",
              }),
          )
          .finally(() => {
            clearTimeout(timer);
            timers.delete(timer);
          });
      }
    };
    loaded.current = () => dispatch({ tag: "Loaded" });
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          dispatch({
            tag: "Visibility",
            visibility: entry.isIntersecting ? "visible" : "hidden",
          });
      },
      { root: section.current?.closest(".workspace"), threshold: 0 },
    );
    if (section.current) observer.observe(section.current);
    return () => {
      disposed = true;
      dispatch({ tag: "Dispose" });
      observer.disconnect();
      for (const timer of timers) clearTimeout(timer);
      loaded.current = () => {};
    };
  }, []);
  return { section, frame, state, onLoad: () => loaded.current() };
}
