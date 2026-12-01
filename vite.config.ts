import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Local dev: `vercel dev` serves /api itself; this lets plain `vite` work too
      // against a separately running `vercel dev` instance on :3000 if you use that flow.
      "/api": { target: "http://localhost:3000", changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
  },
});
