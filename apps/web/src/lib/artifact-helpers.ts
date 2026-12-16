import {
  deletePersistedDraftEdit,
  loadPersistedDraftEdit,
  savePersistedDraftEdit,
} from "./storage";
import type { ArtifactRef } from "./timeline";

const draftEdits = new Map<string, string>();
let artifactCachePurger: ((backendId?: string) => void) | null = null;

function draftEditKey(backendId: string, artifactId: string): string {
  return `${backendId}\0${artifactId}`;
}

export function registerArtifactCachePurger(purger: (backendId?: string) => void): void {
  artifactCachePurger = purger;
}

export function purgeArtifactCache(backendId?: string): void {
  artifactCachePurger?.(backendId);
}

export function hydrateDraftEdits(backendId: string, edits: Record<string, string>): void {
  for (const [artifactId, text] of Object.entries(edits)) {
    const key = draftEditKey(backendId, artifactId);
    if (!draftEdits.has(key)) {
      draftEdits.set(key, text);
    }
  }
}

export function getDraftEdit(backendId: string, artifactId: string): string | undefined {
  return draftEdits.get(draftEditKey(backendId, artifactId));
}

export async function loadDraftEdit(
  backendId: string,
  artifactId: string,
): Promise<string | undefined> {
  const key = draftEditKey(backendId, artifactId);
  const existing = draftEdits.get(key);
  if (existing !== undefined) return existing;
  const persisted = await loadPersistedDraftEdit(backendId, artifactId);
  if (persisted !== null) {
    if (!draftEdits.has(key)) {
      draftEdits.set(key, persisted);
    }
    return draftEdits.get(key);
  }
  return undefined;
}

export function setDraftEdit(backendId: string, artifactId: string, text: string): void {
  draftEdits.set(draftEditKey(backendId, artifactId), text);
  void savePersistedDraftEdit(backendId, artifactId, text);
}

export function deleteDraftEdit(backendId: string, artifactId: string): void {
  draftEdits.delete(draftEditKey(backendId, artifactId));
  void deletePersistedDraftEdit(backendId, artifactId);
}

export function clearDraftEdits(backendId?: string): void {
  if (!backendId) {
    draftEdits.clear();
    return;
  }
  const prefix = `${backendId}\0`;
  for (const key of draftEdits.keys()) {
    if (key.startsWith(prefix)) {
      draftEdits.delete(key);
    }
  }
}

export function buildDraftRevisePrompt(artifact: ArtifactRef): string {
  const channel = artifact.draft?.channel;
  const to = artifact.draft?.to?.trim();
  const details: string[] = [];
  if (channel === "email") {
    details.push("email");
  } else if (channel === "sms") {
    details.push("SMS");
  }
  if (to) {
    details.push(`to ${to}`);
  }
  const context = details.length > 0 ? ` (${details.join(" ")})` : "";
  const title = artifact.title.trim();
  if (!title || /^(?:copy\s+)?draft(?:\s+\d+)?$/i.test(title)) {
    return `Revise this draft${context}: `;
  }
  if (/\bdraft$/i.test(title)) {
    return `Revise the "${title}"${context}: `;
  }
  return `Revise the "${title}" draft${context}: `;
}

export interface DiffLine {
  kind: "file" | "hunk" | "add" | "remove" | "context";
  text: string;
}

export function parseDiffLines(text: string): DiffLine[] {
  const normalized = text.replace(/\r\n/g, "\n");
  return normalized.split("\n").map((line) => {
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff --git ")) {
      return { kind: "file", text: line };
    }
    if (line.startsWith("@@")) {
      return { kind: "hunk", text: line };
    }
    if (line.startsWith("+")) {
      return { kind: "add", text: line };
    }
    if (line.startsWith("-")) {
      return { kind: "remove", text: line };
    }
    return { kind: "context", text: line };
  });
}

export function formatJsonArtifact(text: string): { formatted: string; valid: boolean } {
  try {
    const parsed: unknown = JSON.parse(text);
    return { formatted: JSON.stringify(parsed, null, 2), valid: true };
  } catch {
    return { formatted: text, valid: false };
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }

  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
