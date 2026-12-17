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
 * v2.2 zero-chart-library build: all charts use native SVG primitives, so only lightweight
 * React/UI/Icon vendor chunks remain (`vendor-react`, `vendor-ui`, `vendor-icons`).
 */
const vendorChunks = [
  { name: "vendor-react", test: pkg("react|react-dom|scheduler"), priority: 50 },
  {
    name: "vendor-ui",
    test: pkg(String.raw`radix-ui|@radix-ui[\\/][^\\/]+|cmdk|vaul|cn|clsx|class-variance-authority|tailwind-merge`),
    priority: 40,
  },
  { name: "vendor-icons", test: pkg("lucide-react|simple-icons"), priority: 30 },
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [{ find: /^lucide-react$/, replacement: path.resolve(import.meta.dirname, "src/components/yunshu/icons/index.ts") }, { find: "@", replacement: path.resolve(import.meta.dirname, "src") }],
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
    proxy: {
      "/api": {
        target: process.env.YUNSHU_PREVIEW_API || "http://127.0.0.1:18421",
        changeOrigin: true,
      },
    },
    // The development app and the packaged builds are not the page's.
    watch: { ignored: ["**/.mygo/**", "**/build/**"] },
  },
});
