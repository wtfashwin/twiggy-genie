/** Lower-case, strip accents and punctuation, collapse spaces. Keeps digits. */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Crude singular form, applied to both sides of every comparison so it only needs to be consistent. */
export function singular(word: string): string {
  if (word.length <= 3 || word.endsWith("ss")) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

export function words(text: string): string[] {
  const n = normalize(text);
  return n ? n.split(" ") : [];
}
