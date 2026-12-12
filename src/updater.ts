/// <reference types="vite/client" />
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

/** How often the running app looks for a new version (besides once shortly after start). */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Asks GitHub Releases (latest.json) whether a newer, correctly signed version exists.
 * Only in release builds: a dev build would "update" itself to the installed release.
 */
export async function checkForUpdate(): Promise<Update | null> {
  if (!import.meta.env.PROD) return null;
  return check();
}

/**
 * Downloads, verifies and installs the update. On Windows the installer closes XCMail and
 * starts the new version itself; `relaunch` covers platforms where it doesn't.
 */
export async function installUpdate(
  update: Update,
  onProgress?: (percent: number | null) => void,
  onInstalling?: () => void
): Promise<void> {
  let total = 0;
  let received = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? 0;
      onProgress?.(total ? 0 : null);
    } else if (event.event === "Progress") {
      received += event.data.chunkLength;
      onProgress?.(total ? Math.min(100, Math.round((received / total) * 100)) : null);
    } else if (event.event === "Finished") {
      onProgress?.(100);
      onInstalling?.();
    }
  });
  await relaunch();
}

export type { Update };
