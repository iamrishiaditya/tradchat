import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Cross-platform static UI export helper for Tauri v2 (Desktop & Mobile).
 * Temporarily moves server-only `src/app/api` aside during `output: "export"`
 * because Tauri native bundles call the deployed HTTPS API via
 * `NEXT_PUBLIC_API_BASE_URL`. Always restores `src/app/api` afterwards.
 */
const root = process.cwd();
const apiDir = path.join(root, "src", "app", "api");
const backupDir = path.join(root, ".tauri-api-backup");

if (fs.existsSync(backupDir)) {
  console.error("Backup directory .tauri-api-backup already exists. Clean it up first.");
  process.exit(1);
}

let moved = false;
try {
  if (fs.existsSync(apiDir)) {
    fs.renameSync(apiDir, backupDir);
    moved = true;
  }
  const result = spawnSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["next", "build"],
    {
      stdio: "inherit",
      env: { ...process.env, TAURI_BUILD: "true" },
    }
  );
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  }
} finally {
  if (moved && fs.existsSync(backupDir)) {
    fs.renameSync(backupDir, apiDir);
  }
}
