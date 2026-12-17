import { renderUnicodeCompact } from "uqr";

/**
 * Render a scannable UTF-8 half-block QR code for terminal output.
 */
export function renderTerminalQr(text: string): string {
  return renderUnicodeCompact(text);
}
