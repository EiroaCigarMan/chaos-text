import { defineConfig } from "vite";

// GitHub Pages serves the site from /chaos-text/
export default defineConfig({
  base: "/chaos-text/",
  build: { target: "es2022", chunkSizeWarningLimit: 900 },
});
