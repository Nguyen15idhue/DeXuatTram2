// frontend/vite.config.js
import { defineConfig } from "file:///D:/04_Work/TMT-EGREEN/src-code/DeXuatTram2/frontend/node_modules/vite/dist/node/index.js";
import react from "file:///D:/04_Work/TMT-EGREEN/src-code/DeXuatTram2/frontend/node_modules/@vitejs/plugin-react/dist/index.js";
import tailwindcss from "file:///D:/04_Work/TMT-EGREEN/src-code/DeXuatTram2/frontend/node_modules/@tailwindcss/vite/dist/index.mjs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
var __vite_injected_original_import_meta_url = "file:///D:/04_Work/TMT-EGREEN/src-code/DeXuatTram2/frontend/vite.config.js";
var require2 = createRequire(__vite_injected_original_import_meta_url);
function localSessionProxy(command, mode) {
  const target = process.env.SESSION_LOCAL_PROXY_TARGET;
  if (!target) return null;
  let url;
  try {
    url = new URL(target);
  } catch {
    throw new Error("SESSION_LOCAL_PROXY_TARGET ph\u1EA3i l\xE0 origin HTTP loopback c\xF3 c\u1ED5ng.");
  }
  if (command !== "serve" || mode !== "development" || url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.port || url.origin !== target || process.env.VITE_API_URL !== "/api") {
    throw new Error("Proxy phi\xEAn th\u1EED nghi\u1EC7m ch\u1EC9 d\xF9ng Vite local, API /api v\xE0 backend HTTP loopback c\xF3 c\u1ED5ng.");
  }
  return target;
}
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
        resolve(process.cwd(), "node_modules", "maplibre-gl", "dist")
      ];
      try {
        candidates.push(dirname(require2.resolve("maplibre-gl")));
      } catch {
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
          "copy-maplibre-worker: khong tim thay file worker cua maplibre-gl"
        );
    }
  };
}
var buildConfig = (localTarget) => ({
  ...localTarget && process.env.SESSION_LOCAL_ENV_DIR ? { envDir: process.env.SESSION_LOCAL_ENV_DIR } : {},
  plugins: [
    react(),
    tailwindcss(),
    copyMaplibreWorkerPlugin(),
    {
      name: "local-session-loopback-only",
      configResolved(config) {
        const enabled = config.env.VITE_LOCAL_SESSION_TEST;
        const manual = config.env.VITE_LOCAL_SESSION_MANUAL;
        const regular = config.env.VITE_AUTH_SESSION_ENABLED;
        if (regular && regular !== "true" && regular !== "false") {
          throw new Error("VITE_AUTH_SESSION_ENABLED ch\u1EC9 nh\u1EADn true ho\u1EB7c false.");
        }
        if (regular === "true" && (enabled === "true" || manual === "true" || config.env.VITE_API_URL !== "/api")) {
          throw new Error("Phi\xEAn ch\xEDnh th\u1EE9c c\u1EA7n API /api v\xE0 t\u1EAFt c\xE1c c\u1EDD th\u1EED c\xF4 l\u1EADp.");
        }
        if (enabled && enabled !== "true" && enabled !== "false") {
          throw new Error("VITE_LOCAL_SESSION_TEST ch\u1EC9 nh\u1EADn true ho\u1EB7c false.");
        }
        if (manual && manual !== "true" && manual !== "false") {
          throw new Error("VITE_LOCAL_SESSION_MANUAL ch\u1EC9 nh\u1EADn true ho\u1EB7c false.");
        }
        if (manual === "true" && enabled !== "true") {
          throw new Error("Th\u1EED th\u1EE7 c\xF4ng c\u1EA7n b\u1EADt ch\u1EBF \u0111\u1ED9 phi\xEAn th\u1EED nghi\u1EC7m.");
        }
        if (enabled === "true" && (config.command !== "serve" || config.mode !== "development" || !localTarget || config.env.VITE_API_URL !== "/api")) {
          throw new Error("Ch\u1EBF \u0111\u1ED9 phi\xEAn th\u1EED nghi\u1EC7m c\u1EA7n Vite development, proxy loopback v\xE0 VITE_API_URL=/api.");
        }
        if (localTarget && config.server.host !== "127.0.0.1") {
          throw new Error("Vite th\u1EED phi\xEAn ph\u1EA3i ch\u1EC9 l\u1EAFng nghe 127.0.0.1.");
        }
      }
    }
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
      "@tiptap/extension-placeholder"
    ]
  },
  worker: {
    format: "es"
  },
  server: {
    host: localTarget ? "127.0.0.1" : "0.0.0.0",
    port: 5173,
    allowedHosts: localTarget ? [] : true,
    watch: {
      usePolling: true,
      interval: 1e3,
      ignored: ["**/public/pmtiles/**", "**/dist/**", "**/*.pmtiles"]
    },
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate"
    },
    proxy: {
      "/api": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true
      },
      "/tiles": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true
      },
      "/files": {
        target: localTarget || "http://backend:3000",
        changeOrigin: true
      }
    }
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return void 0;
          const p = id.replace(/\\/g, "/");
          if (p.includes("maplibre-gl")) return void 0;
          if (p.includes("/node_modules/leaflet/") || p.includes("/node_modules/react-leaflet/") || p.includes("@react-leaflet"))
            return "leaflet";
          if (p.includes("/node_modules/react-router") || p.includes("/node_modules/@remix-run/"))
            return "react-vendor";
          if (/\/node_modules\/(react|react-dom|react-is|scheduler)\//.test(p))
            return "react-vendor";
          if (p.includes("/node_modules/mathjs/")) return "mathjs";
          if (p.includes("/node_modules/xlsx/")) return "xlsx";
          if (p.includes("/node_modules/mammoth/")) return "mammoth";
          if (p.includes("/node_modules/recharts/")) return "recharts";
          if (p.includes("/node_modules/echarts/") || p.includes("/node_modules/zrender/"))
            return "echarts";
          if (p.includes("/node_modules/react-grid-layout/") || p.includes("/node_modules/react-resizable/") || p.includes("/node_modules/react-draggable/"))
            return "rgl";
          if (p.includes("/node_modules/jszip/") || p.includes("/node_modules/file-saver/"))
            return "excel-io";
          if (p.includes("/node_modules/lucide-react/")) return "icons";
          return void 0;
        }
      }
    }
  }
});
var vite_config_default = defineConfig(
  ({ command, mode }) => buildConfig(localSessionProxy(command, mode))
);
export {
  vite_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiZnJvbnRlbmQvdml0ZS5jb25maWcuanMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCJEOlxcXFwwNF9Xb3JrXFxcXFRNVC1FR1JFRU5cXFxcc3JjLWNvZGVcXFxcRGVYdWF0VHJhbTJcXFxcZnJvbnRlbmRcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUgPSBcIkQ6XFxcXDA0X1dvcmtcXFxcVE1ULUVHUkVFTlxcXFxzcmMtY29kZVxcXFxEZVh1YXRUcmFtMlxcXFxmcm9udGVuZFxcXFx2aXRlLmNvbmZpZy5qc1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwgPSBcImZpbGU6Ly8vRDovMDRfV29yay9UTVQtRUdSRUVOL3NyYy1jb2RlL0RlWHVhdFRyYW0yL2Zyb250ZW5kL3ZpdGUuY29uZmlnLmpzXCI7aW1wb3J0IHsgZGVmaW5lQ29uZmlnIH0gZnJvbSBcInZpdGVcIjtcclxuaW1wb3J0IHJlYWN0IGZyb20gXCJAdml0ZWpzL3BsdWdpbi1yZWFjdFwiO1xyXG5pbXBvcnQgdGFpbHdpbmRjc3MgZnJvbSBcIkB0YWlsd2luZGNzcy92aXRlXCI7XHJcbmltcG9ydCB7IGNyZWF0ZVJlcXVpcmUgfSBmcm9tIFwibm9kZTptb2R1bGVcIjtcclxuaW1wb3J0IHsgZGlybmFtZSwgcmVzb2x2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcclxuaW1wb3J0IHsgY29weUZpbGVTeW5jLCBta2RpclN5bmMsIGV4aXN0c1N5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xyXG5cclxuY29uc3QgcmVxdWlyZSA9IGNyZWF0ZVJlcXVpcmUoaW1wb3J0Lm1ldGEudXJsKTtcclxuXHJcbmZ1bmN0aW9uIGxvY2FsU2Vzc2lvblByb3h5KGNvbW1hbmQsIG1vZGUpIHtcclxuICBjb25zdCB0YXJnZXQgPSBwcm9jZXNzLmVudi5TRVNTSU9OX0xPQ0FMX1BST1hZX1RBUkdFVDtcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIG51bGw7XHJcbiAgbGV0IHVybDtcclxuICB0cnkge1xyXG4gICAgdXJsID0gbmV3IFVSTCh0YXJnZXQpO1xyXG4gIH0gY2F0Y2gge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiU0VTU0lPTl9MT0NBTF9QUk9YWV9UQVJHRVQgcGhcdTFFQTNpIGxcdTAwRTAgb3JpZ2luIEhUVFAgbG9vcGJhY2sgY1x1MDBGMyBjXHUxRUQ1bmcuXCIpO1xyXG4gIH1cclxuICBpZiAoY29tbWFuZCAhPT0gXCJzZXJ2ZVwiIHx8IG1vZGUgIT09IFwiZGV2ZWxvcG1lbnRcIiB8fFxyXG4gICAgICB1cmwucHJvdG9jb2wgIT09IFwiaHR0cDpcIiB8fCAhW1wiMTI3LjAuMC4xXCIsIFwibG9jYWxob3N0XCIsIFwiWzo6MV1cIl0uaW5jbHVkZXModXJsLmhvc3RuYW1lKSB8fFxyXG4gICAgICAhdXJsLnBvcnQgfHwgdXJsLm9yaWdpbiAhPT0gdGFyZ2V0IHx8IHByb2Nlc3MuZW52LlZJVEVfQVBJX1VSTCAhPT0gXCIvYXBpXCIpIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihcIlByb3h5IHBoaVx1MDBFQW4gdGhcdTFFRUQgbmdoaVx1MUVDN20gY2hcdTFFQzkgZFx1MDBGOW5nIFZpdGUgbG9jYWwsIEFQSSAvYXBpIHZcdTAwRTAgYmFja2VuZCBIVFRQIGxvb3BiYWNrIGNcdTAwRjMgY1x1MUVENW5nLlwiKTtcclxuICB9XHJcbiAgcmV0dXJuIHRhcmdldDtcclxufVxyXG5cclxuLy8gTWFwTGlicmUgdjYgdFx1MUVBMW8gd29ya2VyIGJcdTFFQjFuZyBuZXcgVVJMKCcuL21hcGxpYnJlLWdsLXdvcmtlci5tanMnLCBpbXBvcnQubWV0YS51cmwpXHJcbi8vID0+IGNcdTFFQTduIGZpbGUgd29ya2VyICsgc2hhcmVkIG5cdTFFQjFtIGNcdTFFQTFuaCBjaHVuayB0cm9uZyBkaXN0L2Fzc2V0cyAoVml0ZSBraFx1MDBGNG5nIHRcdTFFRjEgZW1pdCkuXHJcbmZ1bmN0aW9uIGNvcHlNYXBsaWJyZVdvcmtlclBsdWdpbigpIHtcclxuICBjb25zdCBmaWxlcyA9IFtcIm1hcGxpYnJlLWdsLXdvcmtlci5tanNcIiwgXCJtYXBsaWJyZS1nbC1zaGFyZWQubWpzXCJdO1xyXG4gIGxldCBvdXRwdXREaXJlY3Rvcnk7XHJcbiAgcmV0dXJuIHtcclxuICAgIG5hbWU6IFwiY29weS1tYXBsaWJyZS13b3JrZXJcIixcclxuICAgIGFwcGx5OiBcImJ1aWxkXCIsXHJcbiAgICBjb25maWdSZXNvbHZlZChjb25maWcpIHtcclxuICAgICAgb3V0cHV0RGlyZWN0b3J5ID0gcmVzb2x2ZShjb25maWcucm9vdCwgY29uZmlnLmJ1aWxkLm91dERpciwgXCJhc3NldHNcIik7XHJcbiAgICB9LFxyXG4gICAgY2xvc2VCdW5kbGUoKSB7XHJcbiAgICAgIGNvbnN0IG91dERpciA9IG91dHB1dERpcmVjdG9yeTtcclxuICAgICAgY29uc3QgY2FuZGlkYXRlcyA9IFtcclxuICAgICAgICByZXNvbHZlKHByb2Nlc3MuY3dkKCksIFwibm9kZV9tb2R1bGVzXCIsIFwibWFwbGlicmUtZ2xcIiwgXCJkaXN0XCIpLFxyXG4gICAgICBdO1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNhbmRpZGF0ZXMucHVzaChkaXJuYW1lKHJlcXVpcmUucmVzb2x2ZShcIm1hcGxpYnJlLWdsXCIpKSk7XHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8qIGlnbm9yZSAqL1xyXG4gICAgICB9XHJcbiAgICAgIGxldCBjb3BpZWQgPSAwO1xyXG4gICAgICBmb3IgKGNvbnN0IGYgb2YgZmlsZXMpIHtcclxuICAgICAgICBmb3IgKGNvbnN0IGRpciBvZiBjYW5kaWRhdGVzKSB7XHJcbiAgICAgICAgICBjb25zdCBzcmMgPSByZXNvbHZlKGRpciwgZik7XHJcbiAgICAgICAgICBpZiAoZXhpc3RzU3luYyhzcmMpKSB7XHJcbiAgICAgICAgICAgIG1rZGlyU3luYyhvdXREaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xyXG4gICAgICAgICAgICBjb3B5RmlsZVN5bmMoc3JjLCByZXNvbHZlKG91dERpciwgZikpO1xyXG4gICAgICAgICAgICBjb3BpZWQgKz0gMTtcclxuICAgICAgICAgICAgYnJlYWs7XHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChjb3BpZWQgPT09IDApXHJcbiAgICAgICAgdGhpcy53YXJuKFxyXG4gICAgICAgICAgXCJjb3B5LW1hcGxpYnJlLXdvcmtlcjoga2hvbmcgdGltIHRoYXkgZmlsZSB3b3JrZXIgY3VhIG1hcGxpYnJlLWdsXCIsXHJcbiAgICAgICAgKTtcclxuICAgIH0sXHJcbiAgfTtcclxufVxyXG5cclxuY29uc3QgYnVpbGRDb25maWcgPSAobG9jYWxUYXJnZXQpID0+ICh7XHJcbiAgLi4uKGxvY2FsVGFyZ2V0ICYmIHByb2Nlc3MuZW52LlNFU1NJT05fTE9DQUxfRU5WX0RJUiA/IHsgZW52RGlyOiBwcm9jZXNzLmVudi5TRVNTSU9OX0xPQ0FMX0VOVl9ESVIgfSA6IHt9KSxcclxuICBwbHVnaW5zOiBbXHJcbiAgICByZWFjdCgpLCB0YWlsd2luZGNzcygpLCBjb3B5TWFwbGlicmVXb3JrZXJQbHVnaW4oKSxcclxuICAgIHtcclxuICAgICAgbmFtZTogXCJsb2NhbC1zZXNzaW9uLWxvb3BiYWNrLW9ubHlcIixcclxuICAgICAgY29uZmlnUmVzb2x2ZWQoY29uZmlnKSB7XHJcbiAgICAgICAgY29uc3QgZW5hYmxlZCA9IGNvbmZpZy5lbnYuVklURV9MT0NBTF9TRVNTSU9OX1RFU1Q7XHJcbiAgICAgICAgY29uc3QgbWFudWFsID0gY29uZmlnLmVudi5WSVRFX0xPQ0FMX1NFU1NJT05fTUFOVUFMO1xyXG4gICAgICAgIGNvbnN0IHJlZ3VsYXIgPSBjb25maWcuZW52LlZJVEVfQVVUSF9TRVNTSU9OX0VOQUJMRUQ7XHJcbiAgICAgICAgaWYgKHJlZ3VsYXIgJiYgcmVndWxhciAhPT0gXCJ0cnVlXCIgJiYgcmVndWxhciAhPT0gXCJmYWxzZVwiKSB7XHJcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJWSVRFX0FVVEhfU0VTU0lPTl9FTkFCTEVEIGNoXHUxRUM5IG5oXHUxRUFEbiB0cnVlIGhvXHUxRUI3YyBmYWxzZS5cIik7XHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmIChyZWd1bGFyID09PSBcInRydWVcIiAmJiAoZW5hYmxlZCA9PT0gXCJ0cnVlXCIgfHwgbWFudWFsID09PSBcInRydWVcIiB8fCBjb25maWcuZW52LlZJVEVfQVBJX1VSTCAhPT0gXCIvYXBpXCIpKSB7XHJcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQaGlcdTAwRUFuIGNoXHUwMEVEbmggdGhcdTFFRTljIGNcdTFFQTduIEFQSSAvYXBpIHZcdTAwRTAgdFx1MUVBRnQgY1x1MDBFMWMgY1x1MUVERCB0aFx1MUVFRCBjXHUwMEY0IGxcdTFFQURwLlwiKTtcclxuICAgICAgICB9XHJcbiAgICAgICAgaWYgKGVuYWJsZWQgJiYgZW5hYmxlZCAhPT0gXCJ0cnVlXCIgJiYgZW5hYmxlZCAhPT0gXCJmYWxzZVwiKSB7XHJcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJWSVRFX0xPQ0FMX1NFU1NJT05fVEVTVCBjaFx1MUVDOSBuaFx1MUVBRG4gdHJ1ZSBob1x1MUVCN2MgZmFsc2UuXCIpO1xyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAobWFudWFsICYmIG1hbnVhbCAhPT0gXCJ0cnVlXCIgJiYgbWFudWFsICE9PSBcImZhbHNlXCIpIHtcclxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIlZJVEVfTE9DQUxfU0VTU0lPTl9NQU5VQUwgY2hcdTFFQzkgbmhcdTFFQURuIHRydWUgaG9cdTFFQjdjIGZhbHNlLlwiKTtcclxuICAgICAgICB9XHJcbiAgICAgICAgaWYgKG1hbnVhbCA9PT0gXCJ0cnVlXCIgJiYgZW5hYmxlZCAhPT0gXCJ0cnVlXCIpIHtcclxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIlRoXHUxRUVEIHRoXHUxRUU3IGNcdTAwRjRuZyBjXHUxRUE3biBiXHUxRUFEdCBjaFx1MUVCRiBcdTAxMTFcdTFFRDkgcGhpXHUwMEVBbiB0aFx1MUVFRCBuZ2hpXHUxRUM3bS5cIik7XHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmIChlbmFibGVkID09PSBcInRydWVcIiAmJlxyXG4gICAgICAgICAgICAoY29uZmlnLmNvbW1hbmQgIT09IFwic2VydmVcIiB8fCBjb25maWcubW9kZSAhPT0gXCJkZXZlbG9wbWVudFwiIHx8XHJcbiAgICAgICAgICAgICAhbG9jYWxUYXJnZXQgfHwgY29uZmlnLmVudi5WSVRFX0FQSV9VUkwgIT09IFwiL2FwaVwiKSkge1xyXG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiQ2hcdTFFQkYgXHUwMTExXHUxRUQ5IHBoaVx1MDBFQW4gdGhcdTFFRUQgbmdoaVx1MUVDN20gY1x1MUVBN24gVml0ZSBkZXZlbG9wbWVudCwgcHJveHkgbG9vcGJhY2sgdlx1MDBFMCBWSVRFX0FQSV9VUkw9L2FwaS5cIik7XHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmIChsb2NhbFRhcmdldCAmJiBjb25maWcuc2VydmVyLmhvc3QgIT09IFwiMTI3LjAuMC4xXCIpIHtcclxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIlZpdGUgdGhcdTFFRUQgcGhpXHUwMEVBbiBwaFx1MUVBM2kgY2hcdTFFQzkgbFx1MUVBRm5nIG5naGUgMTI3LjAuMC4xLlwiKTtcclxuICAgICAgICB9XHJcbiAgICAgIH0sXHJcbiAgICB9LFxyXG4gIF0sXHJcbiAgb3B0aW1pemVEZXBzOiB7XHJcbiAgICBleGNsdWRlOiBbXCJtYXBsaWJyZS1nbFwiXSxcclxuICAgIGluY2x1ZGU6IFtcclxuICAgICAgXCJyZWFjdFwiLFxyXG4gICAgICBcInJlYWN0LWRvbVwiLFxyXG4gICAgICBcInJlYWN0LXJvdXRlci1kb21cIixcclxuICAgICAgXCJsdWNpZGUtcmVhY3RcIixcclxuICAgICAgXCJsZWFmbGV0XCIsXHJcbiAgICAgIFwicmVhY3QtbGVhZmxldFwiLFxyXG4gICAgICBcIm1hdGhqc1wiLFxyXG4gICAgICBcInhsc3hcIixcclxuICAgICAgXCJtYW1tb3RoXCIsXHJcbiAgICAgIFwianN6aXBcIixcclxuICAgICAgXCJmaWxlLXNhdmVyXCIsXHJcbiAgICAgIFwicmVjaGFydHNcIixcclxuICAgICAgXCJAdGlwdGFwL3JlYWN0XCIsXHJcbiAgICAgIFwiQHRpcHRhcC9zdGFydGVyLWtpdFwiLFxyXG4gICAgICBcIkB0aXB0YXAvZXh0ZW5zaW9uLWxpbmtcIixcclxuICAgICAgXCJAdGlwdGFwL2V4dGVuc2lvbi1pbWFnZVwiLFxyXG4gICAgICBcIkB0aXB0YXAvZXh0ZW5zaW9uLXRhYmxlXCIsXHJcbiAgICAgIFwiQHRpcHRhcC9leHRlbnNpb24teW91dHViZVwiLFxyXG4gICAgICBcIkB0aXB0YXAvZXh0ZW5zaW9uLXBsYWNlaG9sZGVyXCIsXHJcbiAgICBdLFxyXG4gIH0sXHJcbiAgd29ya2VyOiB7XHJcbiAgICBmb3JtYXQ6IFwiZXNcIixcclxuICB9LFxyXG4gIHNlcnZlcjoge1xyXG4gICAgaG9zdDogbG9jYWxUYXJnZXQgPyBcIjEyNy4wLjAuMVwiIDogXCIwLjAuMC4wXCIsXHJcbiAgICBwb3J0OiA1MTczLFxyXG4gICAgYWxsb3dlZEhvc3RzOiBsb2NhbFRhcmdldCA/IFtdIDogdHJ1ZSxcclxuICAgIHdhdGNoOiB7XHJcbiAgICAgIHVzZVBvbGxpbmc6IHRydWUsXHJcbiAgICAgIGludGVydmFsOiAxMDAwLFxyXG4gICAgICBpZ25vcmVkOiBbXCIqKi9wdWJsaWMvcG10aWxlcy8qKlwiLCBcIioqL2Rpc3QvKipcIiwgXCIqKi8qLnBtdGlsZXNcIl0sXHJcbiAgICB9LFxyXG4gICAgaGVhZGVyczoge1xyXG4gICAgICBcIkNhY2hlLUNvbnRyb2xcIjogXCJuby1zdG9yZSwgbm8tY2FjaGUsIG11c3QtcmV2YWxpZGF0ZVwiLFxyXG4gICAgfSxcclxuICAgIHByb3h5OiB7XHJcbiAgICAgIFwiL2FwaVwiOiB7XHJcbiAgICAgICAgdGFyZ2V0OiBsb2NhbFRhcmdldCB8fCBcImh0dHA6Ly9iYWNrZW5kOjMwMDBcIixcclxuICAgICAgICBjaGFuZ2VPcmlnaW46IHRydWUsXHJcbiAgICAgIH0sXHJcbiAgICAgIFwiL3RpbGVzXCI6IHtcclxuICAgICAgICB0YXJnZXQ6IGxvY2FsVGFyZ2V0IHx8IFwiaHR0cDovL2JhY2tlbmQ6MzAwMFwiLFxyXG4gICAgICAgIGNoYW5nZU9yaWdpbjogdHJ1ZSxcclxuICAgICAgfSxcclxuICAgICAgXCIvZmlsZXNcIjoge1xyXG4gICAgICAgIHRhcmdldDogbG9jYWxUYXJnZXQgfHwgXCJodHRwOi8vYmFja2VuZDozMDAwXCIsXHJcbiAgICAgICAgY2hhbmdlT3JpZ2luOiB0cnVlLFxyXG4gICAgICB9LFxyXG4gICAgfSxcclxuICB9LFxyXG4gIGJ1aWxkOiB7XHJcbiAgICBjaHVua1NpemVXYXJuaW5nTGltaXQ6IDEyMDAsXHJcbiAgICByb2xsdXBPcHRpb25zOiB7XHJcbiAgICAgIG91dHB1dDoge1xyXG4gICAgICAgIG1hbnVhbENodW5rcyhpZCkge1xyXG4gICAgICAgICAgaWYgKCFpZC5pbmNsdWRlcyhcIm5vZGVfbW9kdWxlc1wiKSkgcmV0dXJuIHVuZGVmaW5lZDtcclxuICAgICAgICAgIGNvbnN0IHAgPSBpZC5yZXBsYWNlKC9cXFxcL2csIFwiL1wiKTtcclxuICAgICAgICAgIGlmIChwLmluY2x1ZGVzKFwibWFwbGlicmUtZ2xcIikpIHJldHVybiB1bmRlZmluZWQ7XHJcbiAgICAgICAgICBpZiAoXHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL2xlYWZsZXQvXCIpIHx8XHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL3JlYWN0LWxlYWZsZXQvXCIpIHx8XHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCJAcmVhY3QtbGVhZmxldFwiKVxyXG4gICAgICAgICAgKVxyXG4gICAgICAgICAgICByZXR1cm4gXCJsZWFmbGV0XCI7XHJcbiAgICAgICAgICBpZiAoXHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL3JlYWN0LXJvdXRlclwiKSB8fFxyXG4gICAgICAgICAgICBwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy9AcmVtaXgtcnVuL1wiKVxyXG4gICAgICAgICAgKVxyXG4gICAgICAgICAgICByZXR1cm4gXCJyZWFjdC12ZW5kb3JcIjtcclxuICAgICAgICAgIGlmICgvXFwvbm9kZV9tb2R1bGVzXFwvKHJlYWN0fHJlYWN0LWRvbXxyZWFjdC1pc3xzY2hlZHVsZXIpXFwvLy50ZXN0KHApKVxyXG4gICAgICAgICAgICByZXR1cm4gXCJyZWFjdC12ZW5kb3JcIjtcclxuICAgICAgICAgIGlmIChwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy9tYXRoanMvXCIpKSByZXR1cm4gXCJtYXRoanNcIjtcclxuICAgICAgICAgIGlmIChwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy94bHN4L1wiKSkgcmV0dXJuIFwieGxzeFwiO1xyXG4gICAgICAgICAgaWYgKHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL21hbW1vdGgvXCIpKSByZXR1cm4gXCJtYW1tb3RoXCI7XHJcbiAgICAgICAgICBpZiAocC5pbmNsdWRlcyhcIi9ub2RlX21vZHVsZXMvcmVjaGFydHMvXCIpKSByZXR1cm4gXCJyZWNoYXJ0c1wiO1xyXG4gICAgICAgICAgaWYgKFxyXG4gICAgICAgICAgICBwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy9lY2hhcnRzL1wiKSB8fFxyXG4gICAgICAgICAgICBwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy96cmVuZGVyL1wiKVxyXG4gICAgICAgICAgKVxyXG4gICAgICAgICAgICByZXR1cm4gXCJlY2hhcnRzXCI7XHJcbiAgICAgICAgICBpZiAoXHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL3JlYWN0LWdyaWQtbGF5b3V0L1wiKSB8fFxyXG4gICAgICAgICAgICBwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy9yZWFjdC1yZXNpemFibGUvXCIpIHx8XHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL3JlYWN0LWRyYWdnYWJsZS9cIilcclxuICAgICAgICAgIClcclxuICAgICAgICAgICAgcmV0dXJuIFwicmdsXCI7XHJcbiAgICAgICAgICBpZiAoXHJcbiAgICAgICAgICAgIHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL2pzemlwL1wiKSB8fFxyXG4gICAgICAgICAgICBwLmluY2x1ZGVzKFwiL25vZGVfbW9kdWxlcy9maWxlLXNhdmVyL1wiKVxyXG4gICAgICAgICAgKVxyXG4gICAgICAgICAgICByZXR1cm4gXCJleGNlbC1pb1wiO1xyXG4gICAgICAgICAgaWYgKHAuaW5jbHVkZXMoXCIvbm9kZV9tb2R1bGVzL2x1Y2lkZS1yZWFjdC9cIikpIHJldHVybiBcImljb25zXCI7XHJcbiAgICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xyXG4gICAgICAgIH0sXHJcbiAgICAgIH0sXHJcbiAgICB9LFxyXG4gIH0sXHJcbn0pO1xyXG5cclxuZXhwb3J0IGRlZmF1bHQgZGVmaW5lQ29uZmlnKCh7IGNvbW1hbmQsIG1vZGUgfSkgPT5cclxuICBidWlsZENvbmZpZyhsb2NhbFNlc3Npb25Qcm94eShjb21tYW5kLCBtb2RlKSksXHJcbik7XHJcbiJdLAogICJtYXBwaW5ncyI6ICI7QUFBdVYsU0FBUyxvQkFBb0I7QUFDcFgsT0FBTyxXQUFXO0FBQ2xCLE9BQU8saUJBQWlCO0FBQ3hCLFNBQVMscUJBQXFCO0FBQzlCLFNBQVMsU0FBUyxlQUFlO0FBQ2pDLFNBQVMsY0FBYyxXQUFXLGtCQUFrQjtBQUxxSyxJQUFNLDJDQUEyQztBQU8xUSxJQUFNQSxXQUFVLGNBQWMsd0NBQWU7QUFFN0MsU0FBUyxrQkFBa0IsU0FBUyxNQUFNO0FBQ3hDLFFBQU0sU0FBUyxRQUFRLElBQUk7QUFDM0IsTUFBSSxDQUFDLE9BQVEsUUFBTztBQUNwQixNQUFJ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
