function skipCsi(text: string, start: number): number {
  const len = text.length;
  let j = start;
  while (j < len && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x3f) j += 1;
  while (j < len && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j += 1;
  if (j < len && text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e) j += 1;
  return j;
}

/** Strip ANSI SGR/CSI/OSC terminal escape sequences from tool output or progress text. */
export function stripAnsi(text: string): string {
  if (!text.includes("\u001b") && !text.includes("\u009b")) {
    return text;
  }

  let out = "";
  let chunkStart = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const code = text.charCodeAt(i);
    if (code === 0x9b) {
      out += text.slice(chunkStart, i);
      i = skipCsi(text, i + 1);
      chunkStart = i;
      continue;
    }
    if (code === 0x1b && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b) {
        out += text.slice(chunkStart, i);
        i = skipCsi(text, i + 2);
        chunkStart = i;
        continue;
      }
      if (next === 0x5d) {
        out += text.slice(chunkStart, i);
        let j = i + 2;
        while (j < len) {
          const c = text.charCodeAt(j);
          if (c === 0x07) {
            j += 1;
            break;
          }
          if (c === 0x1b && j + 1 < len && text.charCodeAt(j + 1) === 0x5c) {
            j += 2;
            break;
          }
          j += 1;
        }
        i = j;
        chunkStart = i;
        continue;
      }
    }
    i += 1;
  }

  return chunkStart === 0 ? text : out + text.slice(chunkStart);
}

/**
 * Normalize progress text for a single-line activity summary by stripping ANSI codes and
 * picking the latest non-empty line.
 */
export function formatProgressPreviewLine(progress: string): string {
  const cleaned = stripAnsi(progress).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? "";
}
