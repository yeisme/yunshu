import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/** Matches a module id inside `node_modules/<pkg>/`, for both hoisted and isolated installs. */
const pkg = (names: string) => new RegExp(String.raw`[\\/]node_modules[\\/](?:${names})[\\/]`);

/**
 * Long-lived vendor chunks for the production build.
 *
 * Vite 8 bundles with Rolldown: `build.rollupOptions` and `output.manualChunks` are deprecated
 * aliases there, so this uses the native `build.rolldownOptions.output.codeSplitting.groups`.
 *
 * A group also captures the dependencies of what it matches, and when a module matches several
 * groups the higher `priority` wins. Eager groups therefore outrank the lazy ones: otherwise a
 * tiny shared helper (`clsx`, reached from recharts and from every shadcn variant) lands in
 * `vendor-recharts`, and every UI chunk, the entry included, starts importing the chart library.
 *
 * - eager (entry closure): `vendor-react`, `vendor-ui` (+ class-name helpers), `vendor-icons`
 * - lazy (chart routes only): `vendor-recharts`, `vendor-echarts`
 *
 * `vendor-echarts` holds the already tree-shaken echarts/core build plus zrender, ~540 kB
 * minified together. Rather than raising `chunkSizeWarningLimit`, it is emitted as two
 * `vendor-echarts-*` chunks split on the package boundary: zrender (the renderer) is matched
 * first, at a higher priority, so the echarts group cannot absorb it as a dependency.
 */
const vendorChunks = [
  { name: "vendor-react", test: pkg("react|react-dom|scheduler"), priority: 50 },
  {
    name: "vendor-ui",
    test: pkg(String.raw`radix-ui|@radix-ui[\\/][^\\/]+|cmdk|vaul|cn|clsx|class-variance-authority|tailwind-merge`),
    priority: 40,
  },
  { name: "vendor-icons", test: pkg("lucide-react|simple-icons"), priority: 30 },
  { name: "vendor-recharts", test: pkg(String.raw`recharts|d3-[^\\/]+|victory-vendor`), priority: 20 },
  { name: "vendor-echarts", test: pkg("zrender"), priority: 11 },
  { name: "vendor-echarts", test: pkg("echarts"), priority: 10 },
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: { groups: vendorChunks },
      },
    },
  },
  server: {
    // The app loads this address during `mygo dev` (devUrl in mygo.json).
    port: 5173,
    strictPort: true,
    // The development app and the packaged builds are not the page's.
    watch: { ignored: ["**/.mygo/**", "**/build/**"] },
  },
});
