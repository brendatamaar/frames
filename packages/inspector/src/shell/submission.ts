import type { TargetSnapshot } from "../core/inspection";
import { type Command, type Input, type State, step } from "../core/submission";
import { makeDraft, savedId } from "./submission-boundary";
export function createSubmission(
  document: Document,
  view: Window,
  readSelection: () => readonly TargetSnapshot[],
  form: HTMLFormElement,
  comment: HTMLTextAreaElement,
  status: HTMLElement,
  retry: HTMLButtonElement,
  cancel: HTMLButtonElement,
) {
  let state: State = { tag: "idle" };
  let stopped = false;
  const abort = new AbortController();
  const render = () => {
    const busy = state.tag === "capturing" || state.tag === "saving";
    const failed = state.tag === "captureFailed" || state.tag === "saveFailed";
    comment.disabled = busy || failed;
    cancel.hidden = !failed;
    form
      .querySelectorAll<HTMLButtonElement>('button[type="submit"]')
      .forEach((button) => {
        button.disabled = busy || failed;
      });
    retry.hidden = state.tag !== "captureFailed" && state.tag !== "saveFailed";
    switch (state.tag) {
      case "idle":
        status.textContent = "";
        break;
      case "capturing":
        status.textContent = `Capturing ${state.index + 1} of ${state.drafts.length}…`;
        break;
      case "saving":
        status.textContent = `Saving ${state.index + 1} of ${state.drafts.length} (browser fallback if needed)…`;
        break;
      case "captureFailed":
      case "saveFailed":
        status.textContent = `${state.index} saved. ${state.reason}`;
        break;
      case "complete":
        status.textContent = `Saved ${state.ids.length} annotation${state.ids.length === 1 ? "" : "s"}`;
        comment.value = "";
        break;
      case "disposed":
        break;
    }
  };
  const dispatch = (input: Input) => {
    if (stopped) return;
    const [next, commands] = step(state, input);
    state = next;
    render();
    for (const command of commands) void execute(command);
  };
  const execute = async (command: Command) => {
    if (command.tag === "Capture") {
      try {
        const element = document.querySelector(command.draft.target.selector);
        if (!element?.isConnected)
          throw new Error("Selected element is no longer available");
        const expected = command.draft.target.html;
        const trimmed = element.outerHTML.trim();
        const html =
          trimmed.length > 4096 ? `${trimmed.slice(0, 4095)}…` : trimmed;
        if (html !== expected)
          throw new Error("Selected element changed; select it again");
        const moduleUrl = "/__frames/canvas/capture.js";
        const module: {
          captureElement: (element: Element) => Promise<string | undefined>;
        } = await import(moduleUrl);
        const stillMatches = () => {
          const html = element.outerHTML.trim();
          const bounded = html.length > 4096 ? `${html.slice(0, 4095)}…` : html;
          const box = element.getBoundingClientRect();
          const styles = view.getComputedStyle(element);
          return (
            element.isConnected &&
            bounded === command.draft.target.html &&
            Math.abs(box.width - command.draft.target.box.w) < 1 &&
            Math.abs(box.height - command.draft.target.box.h) < 1 &&
            Object.entries(command.draft.target.styles).every(
              ([key, value]) => styles.getPropertyValue(key) === value,
            )
          );
        };
        if (!stillMatches())
          throw new Error(
            "Selected element changed; cancel and select it again",
          );
        const screenshotData = await module.captureElement(element);
        if (!stillMatches())
          throw new Error(
            "Selected element changed during capture; cancel and select it again",
          );
        dispatch({ tag: "Captured", id: command.draft.id, screenshotData });
      } catch (error) {
        dispatch({
          tag: "CaptureFailed",
          id: command.draft.id,
          reason: error instanceof Error ? error.message : "Capture failed",
        });
      }
    } else {
      try {
        const response = await view.fetch("/__frames/annotations", {
          method: "POST",
          referrerPolicy: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(command.payload),
          signal: abort.signal,
        });
        const value: unknown = await response.json();
        if (!response.ok)
          throw new Error(
            value &&
              typeof value === "object" &&
              "error" in value &&
              typeof value.error === "string"
              ? value.error
              : "Could not save annotation",
          );
        dispatch({ tag: "Saved", id: savedId(value, command.payload.id) });
      } catch (error) {
        dispatch({
          tag: "SaveFailed",
          id: command.payload.id,
          reason:
            error instanceof Error
              ? error.message
              : "Could not save annotation",
        });
      }
    }
  };
  const submit = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      const selected = readSelection();
      if (!selected.length)
        throw new Error("Select an element before commenting");
      const drafts = selected.map((target) =>
        makeDraft(
          `ann_${Array.from(view.crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("")}`,
          new Date().toISOString(),
          comment.value,
          view.location.pathname + view.location.search + view.location.hash,
          { width: view.innerWidth, height: view.innerHeight },
          target,
        ),
      );
      dispatch({ tag: "Begin", drafts });
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "Could not submit annotation";
    }
  };
  const retrySave = () => dispatch({ tag: "Retry" });
  form.addEventListener("submit", submit);
  const cancelSave = () => dispatch({ tag: "Cancel" });
  retry.addEventListener("click", retrySave);
  cancel.addEventListener("click", cancelSave);
  render();
  return () => {
    dispatch({ tag: "Dispose" });
    stopped = true;
    abort.abort();
    form.removeEventListener("submit", submit);
    retry.removeEventListener("click", retrySave);
    cancel.removeEventListener("click", cancelSave);
  };
}
