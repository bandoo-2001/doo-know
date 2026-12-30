import type { Studio } from './studio.js';

export const studioLimit = 8_000_000;
export function studioUsage(data: Studio) {
  const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).byteLength;
  const sections = (Object.keys(data) as (keyof Studio)[]).map((key) => ({
    key,
    bytes: bytes(data[key]),
  }));
  const total = bytes(data);
  return {
    total,
    sections,
    remaining: Math.max(studioLimit - total, 0),
    percentage: (100 * total) / studioLimit,
  };
}
