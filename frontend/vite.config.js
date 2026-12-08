import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { copyFileSync, mkdirSync, existsSync } from "node:fs";

const require = createRequire(import.meta.url);

function localSessionProxy(command, mode) {
  const target = process.env.SESSION_LOCAL_PROXY_TARGET;
  if (!target) return null;
  let url;
  try {
    url = new URL(target);
  } catch {
    throw new Error("SESSION_LOCAL_PROXY_TARGET phải là origin HTTP loopback có cổng.");
  }
  if (command !== "serve" || mode !== "development" ||
      url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      !url.port || url.origin !== target || process.env.VITE_API_URL !== "/api") {
    throw new Error("Proxy phiên thử nghiệm chỉ dùng Vite local, API /api và backend HTTP loopback có cổng.");
  }
  return target;
}

// MapLibre v6 tạo worker bằng new URL('./maplibre-gl-worker.mjs', import.meta.url)
// => cần file worker + shared nằm cạnh chunk trong dist/assets (Vite không tự emit).
function copyMaplibreWorkerPlugin() {
  const files = ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"];
  let outputDirectory;
  return {
    name: "copy-maplibre-worker",
    apply: "build",
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir, "assets");
    },
    closeBundle() {
      const outDir = outputDirectory;
      const candidates = [
        resolve(process.cwd(), "node_modules", "maplibre-gl", "dist"),
      ];
      try {
        candidates.push(dirname(require.resolve("maplibre-gl")));
      } catch {
        /* ignore */
      }
      let copied = 0;
      for (const f of files) {
        for (const dir of candidates) {
          const src = resolve(dir, f);
          if (existsSync(src)) {
            mkdirSync(outDir, { recursive: true });
            copyFileSync(src, resolve(outDir, f));
            copied += 1;
            break;
          }
        }
      }
      if (copied === 0)
        this.warn(
          "copy-maplibre-worker: khong tim thay file worker cua maplibre-gl",
        );
    },
  };
}

const buildConfig = (localTarget) => ({
  ...(localTarget && process.env.SESSION_LOCAL_ENV_DIR ? { envDir: process.env.SESSION_LOCAL_ENV_DIR } : {}),
  plugins: [
    react(), tailwindcss(), copyMaplibreWorkerPlugin(),
    {
      name: "local-session-loopback-only",
      configResolved(config) {
        const enabled = config.env.VITE_LOCAL_SESSION_TEST;
        const manual = config.env.VITE_LOCAL_SESSION_MANUAL;
        const regular = config.env.VITE_AUTH_SESSION_ENABLED;
        if (regular && regular !== "true" && regular !== "false") {
          throw new Error("VITE_AUTH_SESSION_ENABLED chỉ nhận true hoặc false.");
        }
        if (regular === "true" && (enabled === "true" || manual === "true" || config.env.VITE_API_URL !== "/api")) {
          throw new Error("Phiên chính thức cần API /api và tắt các cờ thử cô lập.");
        }
        if (enabled && enabled !== "true" && enabled !== "false") {
          throw new Error("VITE_LOCAL_SESSION_TEST chỉ nhận true hoặc false.");
        }
        if (manual && manual !== "true" && manual !== "false") {
          throw new Error("VITE_LOCAL_SESSION_MANUAL chỉ nhận true hoặc false.");
        }
        if (manual === "true" && enabled !== "true") {
          throw new Error("Thử thủ công cần bật chế độ phiên thử nghiệm.");
        }
        if (enabled === "true" &&
            (config.command !== "serve" || config.mode !== "development" ||
             !localTarget || config.env.VITE_API_URL !== "/api")) {
          throw new Error("Chế độ phiên thử nghiệm cần Vite development, proxy loopback và VITE_API_URL=/api.");
        }
        if (localTarget && config.server.host !== "127.0.0.1") {
          throw new Error("Vite thử phiên phải chỉ lắng nghe 127.0.0.1.");
        }
      },
    },
  ],
  optimizeDeps: {
    exclude: ["maplibre-gl"],
    include: [
      "react",
      "react-dom",
      "react-router-dom",
      "lucide-react",
      "leaflet",
      "react-leaflet",
      "mathjs",
      "xlsx",
      "mammoth",
      "jszip",
      "file-saver",
      "recharts",
      "@tiptap/react",
      "@tiptap/starter-kit",
      "@tiptap/extension-link",
      "@tiptap/extension-image",
      "@tiptap/extension-table",
      "@tiptap/extension-youtube",
      "@tiptap/extension-placeholder",
    ],
  },
  worker: {
    format: "es",
  },
  server: {
    host: localTarget ? "127.0.0.1" : "0.0.0.0",
    port: 5173,
    allowedHosts: localTarget ? [] : true,
    watch: {
      usePolling: true,
      interval: 1000,
      ignored: ["**/public/pmtiles/**", "**/dist/**", "**/*.pmtiles"],
    },
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
    proxy: {
      "/api": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true,
      },
      "/tiles": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true,
      },
      "/files": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          const p = id.replace(/\\/g, "/");
          if (p.includes("maplibre-gl")) return undefined;
          if (
            p.includes("/node_modules/leaflet/") ||
            p.includes("/node_modules/react-leaflet/") ||
            p.includes("@react-leaflet")
          )
            return "leaflet";
          if (
            p.includes("/node_modules/react-router") ||
            p.includes("/node_modules/@remix-run/")
          )
            return "react-vendor";
          if (/\/node_modules\/(react|react-dom|react-is|scheduler)\//.test(p))
            return "react-vendor";
          if (p.includes("/node_modules/mathjs/")) return "mathjs";
          if (p.includes("/node_modules/xlsx/")) return "xlsx";
          if (p.includes("/node_modules/mammoth/")) return "mammoth";
          if (p.includes("/node_modules/recharts/")) return "recharts";
          if (
            p.includes("/node_modules/echarts/") ||
            p.includes("/node_modules/zrender/")
          )
            return "echarts";
          if (
            p.includes("/node_modules/react-grid-layout/") ||
            p.includes("/node_modules/react-resizable/") ||
            p.includes("/node_modules/react-draggable/")
          )
            return "rgl";
          if (
            p.includes("/node_modules/jszip/") ||
            p.includes("/node_modules/file-saver/")
          )
            return "excel-io";
          if (p.includes("/node_modules/lucide-react/")) return "icons";
          return undefined;
        },
      },
    },
  },
});

export default defineConfig(({ command, mode }) =>
  buildConfig(localSessionProxy(command, mode)),
);
