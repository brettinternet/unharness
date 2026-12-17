import { encode } from "uqr";

export interface QrSvgData {
  size: number;
  path: string;
}

/**
 * Encode text into a local QR SVG path with a 4-module quiet zone.
 * Always dynamically imported so the encoder stays out of the initial JS bundle.
 */
export function encodeQrSvg(text: string): QrSvgData {
  const result = encode(text, { ecc: "M", border: 4 });
  const modules = result.data;
  const size = modules.length;
  const parts: string[] = [];

  for (let y = 0; y < size; y += 1) {
    const row = modules[y];
    if (!row) continue;
    let x = 0;
    while (x < size) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < size && row[x]) {
        x += 1;
      }
      const width = x - start;
      parts.push(`M${start},${y}h${width}v1h-${width}z`);
    }
  }

  return { size, path: parts.join("") };
}
