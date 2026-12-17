import { readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const web = import.meta.dirname;
const icon = readFileSync(path.resolve(web, "../docs/assets/yunshu-icon.png"));

function showcaseEntry(): Plugin {
  return {
    name: "yunshu-showcase-entry",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/yunshu-icon.png") {
          res.setHeader("Content-Type", "image/png");
          res.end(icon);
          return;
        }
        if (req.url === "/") req.url = "/showcase.html";
        next();
      });
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const html = bundle["showcase.html"];
        if (html?.type !== "asset") this.error("Missing showcase.html");
        delete bundle["showcase.html"];
        this.emitFile({ type: "asset", fileName: "index.html", source: html.source });
        this.emitFile({ type: "asset", fileName: "yunshu-icon.png", source: icon });
        this.emitFile({ type: "asset", fileName: ".nojekyll", source: "" });
        this.emitFile({
          type: "asset",
          fileName: "THIRD_PARTY_FONT_LICENSES.md",
          source: readFileSync(path.resolve(web, "../THIRD_PARTY_FONT_LICENSES.md")),
        });
      },
    },
  };
}

export default defineConfig({
  base: process.env.PAGES_BASE ?? "/yunshu/",
  plugins: [
    // The showcase uses four asterisks for masked amounts.
    {
      name: "showcase-display-copy",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith("/lib/privacy.tsx"))
          return code.replace('PRIVACY_MASK_TEXT = "••••"', 'PRIVACY_MASK_TEXT = "****"');
      },
    },
    react(),
    tailwindcss(),
    showcaseEntry(),
  ],
  resolve: { alias: [{ find: /^lucide-react$/, replacement: path.resolve(web, "src/components/yunshu/icons/index.ts") }, { find: "@", replacement: path.resolve(web, "src") }] },
  build: {
    outDir: "dist-pages",
    emptyOutDir: true,
    rolldownOptions: {
      input: path.resolve(web, "showcase.html"),
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules\/(react|react-dom|scheduler)\//, priority: 20 },
            {
              name: "ui",
              test: /node_modules\/(@radix-ui|radix-ui|cmdk|lucide-react|simple-icons)\//,
              priority: 10,
            },
            {
              // Shared by lazy routes without inflating the home entry chunk.
              name: "showcase-fixtures",
              test: /web[\\/]showcase[\\/]fixtures[\\/]/,
              priority: 8,
            },
          ],
        },
      },
    },
  },
});
