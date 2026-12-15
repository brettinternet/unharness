import {
  assertSecureUspUrl,
  type InfoResponse,
  InfoResponseSchema,
  type PairResponse,
  PairResponseSchema,
  type ProblemDetails,
  ProblemDetailsSchema,
  USP_BASE_PATH,
} from "@unharness/protocol";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type HomeInfoResult =
  | { status: "ok"; info: InfoResponse }
  | { status: "unauthorized" }
  | { status: "unreachable"; message: string };

export class UspApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem?: ProblemDetails;

  constructor(status: number, code: string, message: string, problem?: ProblemDetails) {
    super(message);
    this.name = "UspApiError";
    this.status = status;
    this.code = code;
    this.problem = problem;
  }
}

function buildHomeEndpoint(origin: string, path: string): string {
  const base = assertSecureUspUrl(origin);
  return new URL(`${USP_BASE_PATH}${path}`, base).toString();
}

async function readProblem(response: Response): Promise<ProblemDetails | undefined> {
  try {
    const json: unknown = await response.json();
    const parsed = ProblemDetailsSchema.safeParse(json);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchHomeInfo(
  origin: string,
  fetchFn: FetchLike = fetch,
): Promise<HomeInfoResult> {
  const url = buildHomeEndpoint(origin, "/info");
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch (err) {
    return {
      status: "unreachable",
      message: err instanceof Error ? err.message : "Network request failed",
    };
  }

  if (response.status === 401) {
    return { status: "unauthorized" };
  }

  if (!response.ok) {
    const problem = await readProblem(response);
    return {
      status: "unreachable",
      message: problem?.detail ?? problem?.title ?? `Backend returned HTTP ${response.status}`,
    };
  }

  const json: unknown = await response.json();
  const parsed = InfoResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { status: "unreachable", message: "Invalid /usp/v0/info payload from backend" };
  }
  return { status: "ok", info: parsed.data };
}

export async function pairHomeBackend(
  origin: string,
  input: { code: string; deviceName: string },
  fetchFn: FetchLike = fetch,
): Promise<PairResponse> {
  const url = buildHomeEndpoint(origin, "/pair");
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      code: input.code,
      device_name: input.deviceName,
      credential: "cookie",
    }),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "pairing_invalid",
      problem?.detail ?? problem?.title ?? "Pairing link expired or invalid",
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = PairResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /usp/v0/pair payload from backend");
  }
  return parsed.data;
}

export async function unpairHomeBackend(
  origin: string,
  fetchFn: FetchLike = fetch,
): Promise<"revoked" | "already_unauthenticated"> {
  const url = buildHomeEndpoint(origin, "/devices/current");
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (response.status === 401) {
    return "already_unauthenticated";
  }

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "revoke_failed",
      problem?.detail ?? problem?.title ?? `Unpair failed (HTTP ${response.status})`,
      problem,
    );
  }

  return "revoked";
}
