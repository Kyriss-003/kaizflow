import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const isTauri = Boolean(process.env.TAURI_ENV_PLATFORM);

export default defineConfig({
  plugins: [react()],
  base: "./",
  clearScreen: false,
  server: isTauri
    ? {
        port: 1420,
        strictPort: true,
        host: "127.0.0.1",
      }
    : {
        port: 3000,
        strictPort: true,
        host: "0.0.0.0",
        allowedHosts: true,
      },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
