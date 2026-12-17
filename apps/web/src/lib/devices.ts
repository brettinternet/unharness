import {
  type CreatePairingCodeResponse,
  CreatePairingCodeResponseSchema,
  type DeviceSummary,
  ListDevicesResponseSchema,
  type Scope,
  type UspAuth,
} from "@unharness/protocol";
import {
  buildAuthRequestInit,
  buildHomeEndpoint,
  type FetchLike,
  parseRetryAfterSeconds,
  readProblem,
  resolveRequestAuth,
  UspApiError,
} from "./api";

export async function listPairedDevices(
  origin: string,
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<DeviceSummary[]> {
  const url = buildHomeEndpoint(origin, "/devices");
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "GET",
    credentials,
    headers,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "devices_list_failed",
      problem?.detail ?? problem?.title ?? `Could not load devices (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = ListDevicesResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /usp/v1/devices payload from backend");
  }
  return parsed.data.devices;
}

export async function revokePairedDevice(
  origin: string,
  deviceId: string,
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<void> {
  const url = buildHomeEndpoint(origin, `/devices/${encodeURIComponent(deviceId)}`);
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials,
    headers,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "device_revoke_failed",
      problem?.detail ?? problem?.title ?? `Could not revoke device (HTTP ${response.status})`,
      problem,
    );
  }
}

export async function createPairingCode(
  origin: string,
  input: { scopes?: readonly Scope[] } = {},
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<CreatePairingCodeResponse> {
  const url = buildHomeEndpoint(origin, "/devices/pairing-codes");
  const body = input.scopes !== undefined ? { scopes: [...input.scopes] } : {};
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    if (response.status === 429) {
      const fallback =
        retryAfterSeconds !== undefined
          ? `Too many pairing links minted; try again in ${retryAfterSeconds}s`
          : "Too many pairing links minted; wait a moment and try again";
      throw new UspApiError(
        response.status,
        problem?.code ?? "rate_limited",
        problem?.detail ?? problem?.title ?? fallback,
        problem,
        retryAfterSeconds,
      );
    }
    throw new UspApiError(
      response.status,
      problem?.code ?? "pairing_mint_failed",
      problem?.detail ??
        problem?.title ??
        `Could not create pairing link (HTTP ${response.status})`,
      problem,
      retryAfterSeconds,
    );
  }

  const json: unknown = await response.json();
  const parsed = CreatePairingCodeResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(
      502,
      "invalid_response",
      "Invalid /usp/v1/devices/pairing-codes payload from backend",
    );
  }
  return parsed.data;
}
