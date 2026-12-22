export const USP_PROTOCOL_VERSION = "usp/1" as const;
export const USP_BASE_PATH = "/usp/v1" as const;

export type UspProtocolVersion = typeof USP_PROTOCOL_VERSION;

export interface ParsedEventId {
  epoch: string;
  seq: number;
}

const EPOCH_PATTERN = /^[^:\s]+$/;
const SEQ_PATTERN = /^(0|[1-9][0-9]*)$/;

export function formatEventId(epoch: string, seq: number): string {
  if (typeof epoch !== "string" || epoch.length === 0 || !EPOCH_PATTERN.test(epoch)) {
    throw new TypeError(`Invalid epoch: ${JSON.stringify(epoch)}`);
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError(`Invalid sequence number: ${String(seq)}`);
  }
  return `${epoch}:${seq}`;
}

export function parseEventId(id: string): ParsedEventId | null {
  const sep = id.indexOf(":");
  if (sep <= 0 || sep !== id.lastIndexOf(":")) {
    return null;
  }
  const epoch = id.slice(0, sep);
  const seqStr = id.slice(sep + 1);
  if (!EPOCH_PATTERN.test(epoch) || !SEQ_PATTERN.test(seqStr)) {
    return null;
  }
  const seq = Number(seqStr);
  if (!Number.isSafeInteger(seq)) {
    return null;
  }
  return { epoch, seq };
}

export const DURABLE_EVENT_TYPES = [
  "message.created",
  "message.updated",
  "message.deleted",
  "message.feedback",
  "message.resolution",
  "run.started",
  "tool.started",
  "tool.completed",
  "subagent.started",
  "subagent.completed",
  "approval.requested",
  "approval.resolved",
  "question.requested",
  "question.resolved",
  "artifact.created",
  "run.finished",
  "marker.created",
] as const;

export type DurableEventType = (typeof DURABLE_EVENT_TYPES)[number];

const DURABLE_EVENT_TYPE_SET: ReadonlySet<string> = new Set(DURABLE_EVENT_TYPES);

export function isDurableEventType(event: string): event is DurableEventType {
  return DURABLE_EVENT_TYPE_SET.has(event);
}
