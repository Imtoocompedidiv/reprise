import { defineConfig } from "vite";

export default defineConfig({ base: "/reprise/", build: { target: "es2023" }, worker: { format: "es" } });
