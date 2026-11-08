export type FrameId = string & { readonly __frameId: unique symbol };
export type Route = string & { readonly __route: unique symbol };
export type PresetWidth = 390 | 768 | 1440;
export interface Frame {
  readonly id: FrameId;
  readonly route: Route;
  readonly width: PresetWidth;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}
export interface State {
  readonly tag: "ready";
  readonly frames: readonly Frame[];
  readonly camera: {
    readonly x: number;
    readonly y: number;
    readonly zoom: number;
  };
}
export type Input =
  | {
      readonly tag: "Add";
      readonly id: FrameId;
      readonly route: Route;
      readonly width: PresetWidth;
    }
  | { readonly tag: "Remove"; readonly id: FrameId }
  | {
      readonly tag: "Move";
      readonly id: FrameId;
      readonly x: number;
      readonly y: number;
    }
  | { readonly tag: "Arrange" }
  | { readonly tag: "Pan"; readonly dx: number; readonly dy: number }
  | {
      readonly tag: "Zoom";
      readonly factor: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly tag: "ResetCamera" };
export type Command = never;
export const initial: State = {
  tag: "ready",
  frames: [],
  camera: { x: 32, y: 32, zoom: 1 },
};
const bounded = (n: number) => Math.max(-1e7, Math.min(1e7, n));
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  switch (input.tag) {
    case "Add": {
      if (state.frames.some((frame) => frame.id === input.id)) break;
      const x = state.frames.reduce(
        (edge, frame) => Math.max(edge, frame.x + frame.width + 40),
        0,
      );
      return [
        {
          ...state,
          frames: [
            ...state.frames,
            {
              id: input.id,
              route: input.route,
              width: input.width,
              height: 900,
              x: bounded(x),
              y: 0,
            },
          ],
        },
        [],
      ];
    }
    case "Remove":
      if (!state.frames.some((frame) => frame.id === input.id)) break;
      return [
        {
          ...state,
          frames: state.frames.filter((frame) => frame.id !== input.id),
        },
        [],
      ];
    case "Move":
      if (
        !Number.isFinite(input.x) ||
        !Number.isFinite(input.y) ||
        !state.frames.some((frame) => frame.id === input.id)
      )
        break;
      return [
        {
          ...state,
          frames: state.frames.map((frame) =>
            frame.id === input.id
              ? { ...frame, x: bounded(input.x), y: bounded(input.y) }
              : frame,
          ),
        },
        [],
      ];
    case "Arrange": {
      let x = 0;
      return [
        {
          ...state,
          frames: state.frames.map((frame) => {
            const next = { ...frame, x: bounded(x), y: 0 };
            x += frame.width + 40;
            return next;
          }),
        },
        [],
      ];
    }
    case "Pan":
      if (!Number.isFinite(input.dx) || !Number.isFinite(input.dy)) break;
      return [
        {
          ...state,
          camera: {
            ...state.camera,
            x: bounded(state.camera.x + input.dx),
            y: bounded(state.camera.y + input.dy),
          },
        },
        [],
      ];
    case "Zoom": {
      if (
        !Number.isFinite(input.factor) ||
        input.factor <= 0 ||
        !Number.isFinite(input.x) ||
        !Number.isFinite(input.y)
      )
        break;
      const zoom = Math.max(0.1, Math.min(2, state.camera.zoom * input.factor));
      const ratio = zoom / state.camera.zoom;
      return [
        {
          ...state,
          camera: {
            zoom,
            x: bounded(input.x + (state.camera.x - input.x) * ratio),
            y: bounded(input.y + (state.camera.y - input.y) * ratio),
          },
        },
        [],
      ];
    }
    case "ResetCamera":
      return [{ ...state, camera: initial.camera }, []];
  }
  return [state, []];
}
export function run(
  state: State,
  inputs: readonly Input[],
): readonly [State, readonly Command[]] {
  return inputs.reduce<readonly [State, readonly Command[]]>(
    ([current, commands], input) => {
      const [next, emitted] = step(current, input);
      return [next, [...commands, ...emitted]];
    },
    [state, []],
  );
}
