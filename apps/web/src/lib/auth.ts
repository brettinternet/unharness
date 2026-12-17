import type { UspAuth } from "@unharness/protocol";

export type OriginAuthResolver = (origin: string) => UspAuth | undefined;

let originAuthResolver: OriginAuthResolver | null = null;

export function registerOriginAuthResolver(resolver: OriginAuthResolver): void {
  originAuthResolver = resolver;
}

export function getBackendAuth(backend: { isHome: boolean; bearerToken?: string | null }): UspAuth {
  if (!backend.isHome && backend.bearerToken) {
    return { mode: "bearer", token: backend.bearerToken };
  }
  return { mode: "cookie" };
}

export function resolveRequestAuth(origin: string, explicitAuth?: UspAuth): UspAuth {
  if (explicitAuth) return explicitAuth;
  return originAuthResolver?.(origin) ?? { mode: "cookie" };
}

export function buildAuthRequestInit(
  auth: UspAuth = { mode: "cookie" },
  headers?: HeadersInit,
): { credentials: RequestCredentials; headers: Record<string, string> } {
  const merged: Record<string, string> = {};
  if (headers) {
    const h = new Headers(headers);
    h.forEach((value, key) => {
      merged[key] = value;
    });
  }
  if (auth.mode === "bearer") {
    merged.Authorization = `Bearer ${auth.token}`;
    return { credentials: "omit", headers: merged };
  }
  return { credentials: "same-origin", headers: merged };
}
