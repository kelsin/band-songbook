import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

const api = "http://localhost:3000";

export default defineConfig({
  plugins: [
    sveltekit({
      // SPA: every route is rendered client-side from the index.html shell.
      adapter: adapter({ fallback: "index.html" }),
    }),
  ],
  server: { proxy: { "/api": api, "/auth": api } },
});
