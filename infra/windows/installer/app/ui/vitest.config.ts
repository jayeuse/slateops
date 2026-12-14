import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "#mock-host": path.resolve("src/ipc/mock.ts"),
      "#contract": path.resolve("../contract"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    testTimeout: 15000,
  },
});
