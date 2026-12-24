export function slug(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
export function countWords(input: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of input.toLowerCase().match(/\p{L}+/gu) ?? []) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}
