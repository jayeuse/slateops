import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import path from "node:path";

const allowMock = process.env.UI_MOCK !== "0";

// Single entry, relative base so the host can embed dist/ without a server.
// No network: no proxy, no external URLs; fonts and all assets are bundled.
export default defineConfig(({ mode }) => ({
  base: "./",
  plugins: [tailwindcss()],
  define: {
    // Mock host exists in dev and test builds only. A production build
    // (npm run build, mode production) bakes this to false and aliases the
    // mock module to a stub, so no fixture ships (see src/ipc/host.ts).
    __UI_MOCK__: JSON.stringify(allowMock && mode !== "production"),
  },
  resolve: {
    alias: {
      "#mock-host": path.resolve(mode === "production" ? "src/ipc/mock-stub.ts" : "src/ipc/mock.ts"),
      "#contract": path.resolve("../contract"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Never inline assets as data: URIs: the host CSP (PROTOCOL.md section 2)
    // allows font-src 'self' only, so fonts must ship as files under dist/.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: false,
      },
    },
  },
  server: {
    port: 5174,
    // The screenshot lane disables HMR: production has no dev server, and
    // connect-src 'none' must stay silent in the console gate.
    hmr: process.env["SCREENSHOT"] === "1" ? false : true,
  },
}));
