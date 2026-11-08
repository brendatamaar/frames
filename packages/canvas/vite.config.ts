import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
  base: "/__frames/canvas/",
  plugins: [tailwindcss()],
});
