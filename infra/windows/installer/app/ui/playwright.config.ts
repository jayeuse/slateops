import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const candidates = [
  process.env.PLAYWRIGHT_CHROME_PATH ?? "",
  "/home/ceejaylinux/.cache/puppeteer/chrome/linux-159.0.8154.59/chrome-linux64/chrome",
  "/home/ceejaylinux/.cache/puppeteer/chrome-headless-shell/linux-159.0.8154.59/chrome-headless-shell-linux64/chrome-headless-shell",
];
const executablePath = candidates.find((p) => p !== "" && existsSync(p));

export default defineConfig({
  testDir: "./tests",
  testMatch: "screenshots.spec.ts",
  fullyParallel: true,
  retries: 0,
  workers: 4,
  timeout: 60000,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5174",
    launchOptions: executablePath === undefined ? undefined : { executablePath },
  },
  webServer: {
    command: "vite build --mode test && vite preview --host 127.0.0.1 --port 5174 --strictPort",
    url: "http://127.0.0.1:5174",
    reuseExistingServer: false,
    timeout: 120000,
  },
});
