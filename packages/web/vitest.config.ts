import { defineConfig } from "vitest/config";

// Plain Node environment: the logic under test lives in framework-free TS
// modules, and IndexedDB (plus the IDB* globals idb relies on) comes from
// fake-indexeddb.
export default defineConfig({
  test: {
    name: "web",
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["fake-indexeddb/auto"],
  },
});
