import { USP_PROTOCOL_VERSION } from "@unharness/protocol";

export const WEB_APP_TITLE = "Unharness";
export const WEB_PROTOCOL_VERSION = USP_PROTOCOL_VERSION;

export {
  DEV_CSP_HEADER,
  STRICT_CSP,
  STRICT_CSP_DIRECTIVES,
  STRICT_CSP_HEADER,
  validateStrictCsp,
} from "./lib/csp";
export {
  checkHomeOriginTransport,
  consumePairingFragment,
  detectDeviceName,
  extractPairingCodeFromHash,
  parsePairingInput,
} from "./lib/pairing";
