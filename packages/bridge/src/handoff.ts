import type { HandoffArtifact } from "@unharness/protocol";

/**
 * Format a portable USP handoff artifact into a deterministic seed prompt for
 * ACP, Pi RPC, and `exec` bridge adapters.
 *
 * Identical inputs always produce byte-identical output (no wall-clock timestamps
 * or random identifiers), preserving every field of the handoff payload.
 */
export function formatHandoffSeedPrompt(handoff: HandoffArtifact, initialMessage?: string): string {
  const sections: string[] = [];

  const headerLines = [
    `# Handoff: ${handoff.title}`,
    "",
    `- Source: ${handoff.source_backend_id} / ${handoff.source_session_id}`,
  ];
  if (handoff.git !== undefined) {
    const gitParts: string[] = [];
    if (handoff.git.repo) gitParts.push(handoff.git.repo);
    if (handoff.git.branch) gitParts.push(`@${handoff.git.branch}`);
    if (handoff.git.base_sha) gitParts.push(`(${handoff.git.base_sha})`);
    if (gitParts.length > 0) {
      headerLines.push(`- Git: ${gitParts.join(" ")}`);
    }
  }
  sections.push(headerLines.join("\n"));

  sections.push(`## Goal\n${handoff.goal}`);

  if (handoff.summary.trim().length > 0) {
    sections.push(`## Summary\n${handoff.summary}`);
  }

  if (handoff.constraints.length > 0) {
    sections.push(`## Constraints\n${handoff.constraints.map((c) => `- ${c}`).join("\n")}`);
  }

  if (handoff.files.length > 0) {
    sections.push(
      `## Files\n${handoff.files
        .map((f) =>
          f.note && f.note.trim().length > 0 ? `- \`${f.path}\` — ${f.note}` : `- \`${f.path}\``,
        )
        .join("\n")}`,
    );
  }

  if (handoff.anchors.length > 0) {
    sections.push(
      `## Transcript Anchors\n${handoff.anchors
        .map((a) =>
          a.preview && a.preview.trim().length > 0
            ? `- #${String(a.entry_id)}: ${a.preview}`
            : `- #${String(a.entry_id)}`,
        )
        .join("\n")}`,
    );
  }

  if (handoff.open_questions.length > 0) {
    sections.push(`## Open Questions\n${handoff.open_questions.map((q) => `- ${q}`).join("\n")}`);
  }

  const trimmedInitial = initialMessage?.trim() ?? "";
  if (trimmedInitial.length > 0) {
    sections.push(`## Initial Instructions\n${trimmedInitial}`);
  }

  return sections.join("\n\n");
}
