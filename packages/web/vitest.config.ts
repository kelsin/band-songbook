import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { defineConfig } from "vitest/config";

// Logic lives in framework-free TS modules and runs in a plain Node
// environment; component tests opt into jsdom with a
// `// @vitest-environment jsdom` docblock. IndexedDB (plus the IDB* globals
// idb relies on) comes from fake-indexeddb.
export default defineConfig({
  plugins: [svelte(), svelteTesting()],
  test: {
    name: "web",
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["fake-indexeddb/auto"],
  },
});
