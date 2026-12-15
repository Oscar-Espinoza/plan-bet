import adapter from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 6000,
        },
      },
    },
  },
  plugins: [
    tailwindcss(),
    sveltekit({
      adapter: adapter({ config: "wrangler.build.jsonc" }),
      // Cache the shared shell stylesheet once across routes. Small page
      // styles still inline for first paint and are pruned by optimizePageHtml.
      inlineStyleThreshold: 12_000,
      serviceWorker: {
        register: true,
      },
    }),
  ],
});
