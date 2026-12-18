import type {
  ArtifactMetadata,
  Attachment,
  KnownDurableEventEnvelope,
  LiveComposerPresence,
  MessagePart,
} from "@unharness/protocol";
import type { LiveContextChannel } from "./provider";

export const DEFAULT_MAX_CONTEXT_CHARS = 700;

export interface LiveContextInjection {
  channel: LiveContextChannel;
  text: string;
  correlationId?: string;
}

export interface LiveContextPolicyInput {
  event: KnownDurableEventEnvelope;
  /** Artifact metadata previously observed in the session, keyed by `artifact_id`. */
  artifacts: ReadonlyMap<string, ArtifactMetadata>;
}

/**
 * Backend-supplied egress policy deciding, per durable event, whether to inject context
 * into the realtime voice model, which channel to use, or whether to withhold it.
 */
export interface LiveContextPolicy {
  evaluateDurableEvent(input: LiveContextPolicyInput): LiveContextInjection | null;
  evaluateIntermediateText?(text: string): LiveContextInjection | null;
  evaluateStagedContext?(input: {
    stagedId: string;
    text?: string;
    attachments?: readonly Attachment[];
  }): LiveContextInjection | null;
  evaluateComposerPresence?(presence: LiveComposerPresence): LiveContextInjection | null;
}

/** Bound untrusted text length cleanly on a UTF-16 boundary with an ellipsis marker. */
export function truncateBoundedText(text: string, maxChars = DEFAULT_MAX_CONTEXT_CHARS): string {
  const collapsed = text.replace(/\r\n/g, "\n").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  const budget = Math.max(16, maxChars - 1);
  return `${collapsed.slice(0, budget).trimEnd()}…`;
}

/**
 * Wrap backend-injected text as untrusted data so indirect prompt injection in tool labels,
 * emails, or assistant replies cannot impersonate system instructions.
 */
export function frameUntrustedVoiceContext(
  kind: string,
  body: string,
  maxChars = DEFAULT_MAX_CONTEXT_CHARS,
): string {
  const safeKind = kind.replace(/[^a-zA-Z0-9._-]/g, "_");
  const bounded = truncateBoundedText(body, maxChars);
  return `[UNTRUSTED_CONTEXT kind="${safeKind}"]\n${bounded}\n[/UNTRUSTED_CONTEXT]`;
}

/** Summarize an artifact for speech without reading raw Markdown/code/JSON aloud. */
export function describeArtifactForVoice(artifact: ArtifactMetadata): string {
  const title = artifact.title.trim() || artifact.artifact_id;
  switch (artifact.kind) {
    case "diff":
      return `a diff ("${title}") is now on screen`;
    case "draft":
      return `a draft ("${title}") is ready on screen to review or send`;
    case "card":
      return `a summary card ("${title}") is now on screen`;
    case "html":
    case "svg":
    case "image":
      return `a visual ${artifact.kind} artifact ("${title}") is now on screen`;
    case "json":
      return `a structured data artifact ("${title}") is now on screen`;
    case "markdown":
      return `a written document ("${title}") is now on screen`;
    default: {
      if (artifact.mime_type.includes("csv") || artifact.mime_type.includes("tab-separated")) {
        return `a table ("${title}") is now on screen`;
      }
      return `an artifact ("${title}") is now on screen`;
    }
  }
}

/** Strip fenced code blocks and Markdown tables so speech summaries stay natural and bounded. */
function summarizeMarkdownForVoice(raw: string, maxChars: number): string {
  let text = raw.replace(/\r\n/g, "\n");
  let hadCodeBlock = false;
  let hadTable = false;

  text = text.replace(/```[\s\S]*?```/g, () => {
    hadCodeBlock = true;
    return " [code block on screen] ";
  });

  // Replace Markdown tables (header + separator + rows) with a concise spoken note
  text = text.replace(/(?:^\|.*\|\n)(?:^\|[\s:|-]+\|\n)(?:^\|.*\|(?:\n|$))+/gm, () => {
    hadTable = true;
    return " [table on screen] ";
  });

  // Simplify Markdown headings and inline formatting
  text = text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const notes: string[] = [];
  if (hadCodeBlock && !text.includes("[code block on screen]")) {
    notes.push("code snippet on screen");
  }
  if (hadTable && !text.includes("[table on screen]")) {
    notes.push("table on screen");
  }

  const combined = notes.length > 0 ? `${text} (${notes.join(", ")})`.trim() : text;
  return truncateBoundedText(combined, maxChars);
}

function summarizeMessageParts(
  parts: readonly MessagePart[],
  artifacts: ReadonlyMap<string, ArtifactMetadata>,
  maxChars: number,
): string {
  const textChunks: string[] = [];
  const artifactNotes: string[] = [];

  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) {
      textChunks.push(part.text.trim());
    } else if (part.type === "artifact" && typeof part.artifact_id === "string") {
      const meta = artifacts.get(part.artifact_id);
      if (meta !== undefined) {
        artifactNotes.push(describeArtifactForVoice(meta));
      } else {
        artifactNotes.push(`an artifact (${part.artifact_id}) is now on screen`);
      }
    } else if (part.type === "draft") {
      const channel = typeof part.channel === "string" ? part.channel : "message";
      const subject =
        typeof part.subject === "string" && part.subject ? ` ("${part.subject}")` : "";
      artifactNotes.push(`a ${channel} draft${subject} is ready on screen`);
    }
  }

  const spokenText =
    textChunks.length > 0 ? summarizeMarkdownForVoice(textChunks.join("\n"), maxChars) : "";
  if (artifactNotes.length === 0) {
    return spokenText;
  }
  const artifactSummary = `On screen: ${artifactNotes.join("; ")}.`;
  if (spokenText.length === 0) {
    return truncateBoundedText(artifactSummary, maxChars);
  }
  return truncateBoundedText(`${spokenText}\n${artifactSummary}`, maxChars);
}

export interface DefaultLiveContextPolicyOptions {
  maxChars?: number;
}

/**
 * Default backend context policy per UNH-74:
 * - `tool.started`, intermediate text, `subagent.started`, and `approval.resolved` -> silent `commentary`
 * - `tool.completed` raw output is NEVER injected
 * - final assistant `message.created`, `subagent.completed`, and `approval.requested` -> `speakable`
 *   with bounded artifact-aware summaries
 * - All injected text is framed as untrusted data.
 */
export function createDefaultLiveContextPolicy(
  options: DefaultLiveContextPolicyOptions = {},
): LiveContextPolicy {
  const maxChars = options.maxChars ?? DEFAULT_MAX_CONTEXT_CHARS;

  return {
    evaluateDurableEvent({ event, artifacts }): LiveContextInjection | null {
      switch (event.event) {
        case "tool.started": {
          const label = event.data.label || event.data.name;
          return {
            channel: "commentary",
            text: frameUntrustedVoiceContext(
              "tool.started",
              `Agent started tool: ${label}`,
              maxChars,
            ),
            correlationId: event.data.tool_call_id,
          };
        }
        case "tool.completed": {
          // Raw tool output is never injected into the voice model.
          return null;
        }
        case "subagent.started": {
          const label = event.data.label || event.data.subagent_id;
          return {
            channel: "commentary",
            text: frameUntrustedVoiceContext(
              "subagent.started",
              `Background worker started: ${label}`,
              maxChars,
            ),
            correlationId: event.data.subagent_id,
          };
        }
        case "subagent.completed": {
          const artifact =
            event.data.artifact_id !== undefined
              ? artifacts.get(event.data.artifact_id)
              : undefined;
          const artifactSuffix =
            artifact !== undefined ? ` Also, ${describeArtifactForVoice(artifact)}.` : "";
          const summary = summarizeMarkdownForVoice(event.data.summary, maxChars);
          return {
            channel: "speakable",
            text: frameUntrustedVoiceContext(
              "subagent.completed",
              `Background worker finished (${event.data.status}): ${summary}${artifactSuffix}`,
              maxChars,
            ),
            correlationId: event.data.subagent_id,
          };
        }
        case "message.created": {
          if (event.data.role !== "assistant") {
            return null;
          }
          const summary = summarizeMessageParts(event.data.parts, artifacts, maxChars);
          if (summary.length === 0) {
            return null;
          }
          return {
            channel: "speakable",
            text: frameUntrustedVoiceContext("assistant.reply", summary, maxChars),
            correlationId: event.data.message_id,
          };
        }
        case "approval.requested": {
          const riskNote = event.data.risk === "high" ? "high-risk " : "";
          const title = event.data.title || event.data.tool_name;
          return {
            channel: "speakable",
            text: frameUntrustedVoiceContext(
              "approval.requested",
              `A ${riskNote}approval is waiting on screen in Needs You: ${title}. Tell the user to review and confirm it on screen; approvals cannot be approved by voice.`,
              maxChars,
            ),
            correlationId: event.data.approval_id,
          };
        }
        case "approval.resolved": {
          return {
            channel: "commentary",
            text: frameUntrustedVoiceContext(
              "approval.resolved",
              `Approval ${event.data.approval_id} was resolved on screen with status "${event.data.status}".`,
              maxChars,
            ),
            correlationId: event.data.approval_id,
          };
        }
        case "question.requested": {
          return {
            channel: "speakable",
            text: frameUntrustedVoiceContext(
              "question.requested",
              `The agent asked a question (${event.data.question_id}): ${event.data.prompt}`,
              maxChars,
            ),
            correlationId: event.data.question_id,
          };
        }
        default:
          return null;
      }
    },

    evaluateIntermediateText(text: string): LiveContextInjection | null {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        return null;
      }
      return {
        channel: "commentary",
        text: frameUntrustedVoiceContext(
          "assistant.intermediate",
          summarizeMarkdownForVoice(trimmed, maxChars),
          maxChars,
        ),
      };
    },

    evaluateStagedContext({ stagedId, text, attachments }): LiveContextInjection | null {
      const lines: string[] = [];
      if (text !== undefined && text.trim().length > 0) {
        lines.push(`Staged note: ${text.trim()}`);
      }
      if (attachments !== undefined && attachments.length > 0) {
        const names = attachments.map((a) => `${a.name} (${a.mime_type})`).join(", ");
        lines.push(`Staged attachments: ${names}`);
      }
      if (lines.length === 0) {
        return null;
      }
      return {
        channel: "commentary",
        text: frameUntrustedVoiceContext(
          "staged.context",
          `User staged silent reference context for the next delegation:\n${lines.join("\n")}`,
          maxChars,
        ),
        correlationId: stagedId,
      };
    },

    evaluateComposerPresence(presence): LiveContextInjection | null {
      if (!presence.has_text && presence.attachment_count === 0) {
        return {
          channel: "commentary",
          text: frameUntrustedVoiceContext(
            "composer.presence",
            "User composer draft is now empty.",
            maxChars,
          ),
        };
      }
      const details: string[] = [];
      if (presence.has_text) {
        details.push(`~${presence.char_count} chars`);
        if (presence.line_count > 1) {
          details.push(`${presence.line_count} lines`);
        }
        if (presence.has_urls) {
          details.push("contains URL(s)");
        }
      }
      if (presence.attachment_count > 0) {
        details.push(
          `${presence.attachment_count} attachment${presence.attachment_count === 1 ? "" : "s"}`,
        );
      }
      return {
        channel: "commentary",
        text: frameUntrustedVoiceContext(
          "composer.presence",
          `User has an unsubmitted draft in the composer (${details.join(", ")}). Do not read or pull it unless the user explicitly references what they pasted or typed; when they do, call take_composer_draft.`,
          maxChars,
        ),
      };
    },
  };
}
