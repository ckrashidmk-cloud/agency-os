import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// Separate from vite.config.js so tests never load .env files.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.js"],
    include: ["src/**/*.test.{js,jsx}", "supabase/functions/**/*.test.ts"],
    restoreMocks: true,
    // Dialog tests type into many fields; under full parallel load they can pass 15 s.
    testTimeout: 30000,
  },
});
