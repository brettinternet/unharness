import type { ErrorCode, ProblemDetails } from "../schemas/common";

export const PROBLEM_JSON_CONTENT_TYPE = "application/problem+json; charset=utf-8";
export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

const DEFAULT_TITLES: Record<ErrorCode, string> = {
  unauthorized: "Unauthorized",
  forbidden: "Forbidden",
  not_found: "Not Found",
  invalid_request: "Invalid Request",
  pairing_invalid: "Invalid Pairing Code",
  run_active: "Run Active",
  question_closed: "Question Closed",
  capability_unsupported: "Capability Unsupported",
  payload_too_large: "Payload Too Large",
  unsupported_media_type: "Unsupported Media Type",
  rate_limited: "Rate Limited",
  agent_rejected: "Agent Rejected",
  agent_unavailable: "Agent Unavailable",
  delivery_unconfirmed: "Delivery Unconfirmed",
};

export interface ProblemOptions {
  title?: string;
  detail?: string;
  type?: string;
  instance?: string;
}

export function problemDetails(
  status: number,
  code: ErrorCode,
  options: ProblemOptions = {},
): ProblemDetails {
  const body: ProblemDetails = {
    title: options.title ?? DEFAULT_TITLES[code],
    status,
    code,
  };
  if (options.detail !== undefined) {
    body.detail = options.detail;
  }
  if (options.type !== undefined) {
    body.type = options.type;
  }
  if (options.instance !== undefined) {
    body.instance = options.instance;
  }
  return body;
}

export type ExtraHeaders = ConstructorParameters<typeof Headers>[0];

export function problemResponse(
  status: number,
  code: ErrorCode,
  options: ProblemOptions = {},
  extraHeaders?: ExtraHeaders,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", PROBLEM_JSON_CONTENT_TYPE);
  return new Response(JSON.stringify(problemDetails(status, code, options)), {
    status,
    headers,
  });
}

export function jsonResponse(data: unknown, status = 200, extraHeaders?: ExtraHeaders): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", JSON_CONTENT_TYPE);
  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}
