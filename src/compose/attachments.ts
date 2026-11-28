import { invoke } from "@tauri-apps/api/core";
import { composeText } from "../i18n/messages/compose";

/**
 * Hands a file the user dropped onto the app to the backend, which stores it in XCMail's
 * outgoing-attachments folder and returns its path (used like a file picked in the dialog).
 *
 * Needed because HTML5 drag & drop only gives the page the file's *content*, not its path
 * (Tauri's own path-based drop handler is disabled so in-app drag & drop works on Windows).
 * The bytes go as a raw IPC body, not JSON, so large files don't get expanded 4×.
 */
export async function stageAttachment(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<string>("stage_attachment", bytes, {
    headers: { "X-File-Name": encodeURIComponent(file.name || composeText.get().attachmentFileName) },
  });
}

export const MAX_ATTACHMENTS_TOTAL_BYTES = 25 * 1024 * 1024;
