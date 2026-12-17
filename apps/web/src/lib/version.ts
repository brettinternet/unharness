declare const __CLIENT_VERSION__: string | undefined;

export const CLIENT_VERSION =
  typeof __CLIENT_VERSION__ === "string" && __CLIENT_VERSION__.length > 0
    ? __CLIENT_VERSION__
    : "dev";
