/** Preserve every character, including surrogate pairs, while bounding each speech request. */
export function speechChunks(text: string, limit = 500): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Invalid speech chunk limit');
  const points = Array.from(text);
  const chunks: string[] = [];
  while (points.length) {
    let end = Math.min(limit, points.length);
    if (end < points.length) {
      for (let i = end - 1; i > end / 2; i--) {
        if (/\s/.test(points[i])) { end = i + 1; break; }
      }
    }
    chunks.push(points.splice(0, end).join(''));
  }
  return chunks;
}
