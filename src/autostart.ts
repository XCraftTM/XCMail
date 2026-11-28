/// <reference types="vite/client" />
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

// Set once the default was applied, so turning autostart off in the settings sticks.
const DEFAULT_APPLIED_KEY = "xcmail.autostartDefaultApplied.v1";

/**
 * Turns "Mit Windows starten" on the first time the installed app runs. Only in production
 * builds: in `tauri dev` the registered path would be the debug executable.
 */
export async function applyAutostartDefault(): Promise<void> {
  if (!import.meta.env.PROD) return;
  try {
    if (!localStorage.getItem(DEFAULT_APPLIED_KEY)) {
      await enable();
      localStorage.setItem(DEFAULT_APPLIED_KEY, "1");
    } else if (await isEnabled()) {
      // Rewrite the entry so it points at this executable (install path may have changed).
      await enable();
    }
  } catch {
    // Not fatal: the switch in the settings shows the real state.
  }
}

export async function getAutostartEnabled(): Promise<boolean> {
  return isEnabled();
}

export async function setAutostartEnabled(on: boolean): Promise<void> {
  if (on) await enable();
  else await disable();
  try {
    localStorage.setItem(DEFAULT_APPLIED_KEY, "1");
  } catch {}
}
