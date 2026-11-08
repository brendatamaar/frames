import { create } from "zustand";
import { type Input, initial, type State, step } from "../core/canvas";

interface CanvasStore {
  readonly canvas: State;
  readonly dispatch: (input: Input) => void;
}
export const useCanvas = create<CanvasStore>((set) => ({
  canvas: initial,
  dispatch: (input) =>
    set((store) => ({ canvas: step(store.canvas, input)[0] })),
}));
