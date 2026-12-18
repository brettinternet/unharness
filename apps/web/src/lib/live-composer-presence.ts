import type { LiveComposerPresence } from "@unharness/protocol";

const COMPOSER_URL_PATTERN = /https?:\/\/\S+/i;

/**
 * Compute privacy-preserving composer presence metadata (never includes draft text or URLs).
 * Returns empty presence when suppressed (e.g. `/` slash commands or Needs You replies).
 */
export function computeLiveComposerPresence(
  text: string,
  attachmentCount: number,
  suppress = false,
): LiveComposerPresence {
  if (suppress) {
    return {
      has_text: false,
      char_count: 0,
      line_count: 0,
      has_urls: false,
      attachment_count: 0,
    };
  }
  const trimmed = text.trim();
  const hasText = trimmed.length > 0;
  return {
    has_text: hasText,
    char_count: hasText ? trimmed.length : 0,
    line_count: hasText ? trimmed.split(/\r?\n/).length : 0,
    has_urls: hasText && COMPOSER_URL_PATTERN.test(trimmed),
    attachment_count: Math.max(0, attachmentCount),
  };
}
