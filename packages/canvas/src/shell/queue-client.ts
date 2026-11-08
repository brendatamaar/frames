import { decodeQueueResponse } from "@frames/protocol/schema";
import {
  type Command,
  type Input,
  initial,
  type Operation,
  type State,
  step,
} from "../core/queue";
import { wireRequest } from "./queue-boundary";
export function createQueueClient(
  url: string,
  publish: (state: State) => void,
) {
  let state = initial;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (timer !== undefined) clearTimeout(timer);
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
      socket = undefined;
    }
  };
  const dispatch = (input: Input) => {
    const [next, commands] = step(state, input);
    state = next;
    publish(state);
    for (const command of commands) execute(command);
  };
  const execute = (command: Command) => {
    switch (command.tag) {
      case "OpenSocket": {
        close();
        const attempt = command.attempt;
        try {
          socket = new WebSocket(url);
        } catch {
          dispatch({
            tag: "Closed",
            attempt,
            reason: "Queue connection unavailable",
          });
          return;
        }
        const connection = socket;
        connection.onopen = () => dispatch({ tag: "Opened", attempt });
        connection.onmessage = (event) => {
          try {
            if (typeof event.data !== "string")
              throw new Error("Invalid queue response");
            const response = decodeQueueResponse(JSON.parse(event.data));
            switch (response.tag) {
              case "queue/snapshot":
                dispatch({
                  tag: "Snapshot",
                  attempt,
                  requestId: response.requestId,
                  annotations: response.annotations,
                  history: response.history,
                });
                break;
              case "queue/changed":
                dispatch({ tag: "Changed", attempt });
                break;
              case "queue/error":
                dispatch({
                  tag: "Error",
                  attempt,
                  requestId: response.requestId,
                  reason: response.message,
                });
                break;
            }
          } catch {
            connection.close(1002, "Invalid queue response");
            dispatch({
              tag: "Closed",
              attempt,
              reason: "Invalid queue response; reconnecting",
            });
          }
        };
        connection.onclose = () =>
          dispatch({
            tag: "Closed",
            attempt,
            reason: "Queue disconnected; reconnecting",
          });
        connection.onerror = () => connection.close();
        break;
      }
      case "Send":
        if (socket?.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify(wireRequest(command.operation, command.requestId)),
          );
        else
          dispatch({
            tag: "Closed",
            attempt: state.attempt,
            reason: "Queue disconnected; reconnecting",
          });
        break;
      case "ScheduleReconnect":
        timer = setTimeout(
          () => dispatch({ tag: "Reconnect", attempt: command.attempt }),
          command.after,
        );
        break;
      case "CloseSocket":
        close();
        break;
    }
  };
  dispatch({ tag: "Start" });
  return {
    request: (operation: Operation) =>
      dispatch({ tag: "UserOperation", operation }),
    error: (reason: string) => dispatch({ tag: "LocalError", reason }),
    dispose: () => dispatch({ tag: "Dispose" }),
  };
}
