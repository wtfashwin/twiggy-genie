import { normalize } from "@/core/text";

/**
 * Decides, in code, whether a reply is a plain "yes" to the pending order preview.
 * Deliberately strict: any edit, question or hedge ("yes but make it two") is not a yes,
 * and goes to the model instead. English and Hinglish.
 */

const YES_WORDS = new Set([
  "yes", "yeah", "yea", "yep", "yup", "y", "ya", "sure", "ok", "okay", "okk", "k", "kk", "confirm", "confirmed",
  "correct", "right", "perfect", "great", "fine", "absolutely", "definitely", "proceed", "place", "done",
  "haan", "han", "haa", "ha", "ji", "bilkul", "theek", "thik", "thick", "chalo", "chalega",
]);

const FILLER = new Set([
  "please", "pls", "plz", "go", "ahead", "it", "the", "order", "now", "and", "do", "that", "this", "kar", "karo",
  "kardo", "de", "dijiye", "hai", "bhai", "sir", "thanks", "thank", "you", "sounds", "good", "looks", "all", "set",
  "its", "is", "for", "with", "just", "me", "a", "my", "on", "then", "send", "book", "lets", "karo",
]);

/** Phrases that are a yes on their own, made only of filler words. */
const YES_PHRASE = /\b(go ahead|sounds good|looks good|do it|place it|place the order|place order|book it|kar do|kardo|order karo|send it|lets go)\b/;

const BLOCKERS =
  /\b(no|not|dont|nope|nah|never|wait|hold|stop|cancel|change|swap|replace|instead|but|remove|add|make|less|more|extra|without|other|another|what|why|how|which|when|where|nahi|nahin|na|mat|ruko|badlo|hatao|aur|kya|kaise)\b/;

const POSITIVE_EMOJI = /^(?:\p{Extended_Pictographic}|\s)*$/u;

export function isAffirmation(text: string): boolean {
  const raw = text.trim();
  if (!raw || raw.length > 80) return false;
  if (POSITIVE_EMOJI.test(raw)) return /👍|✅|👌|🙏/u.test(raw);
  if (/\?\s*$/.test(raw)) return false;
  const t = normalize(raw);
  if (!t || BLOCKERS.test(t)) return false;
  const words = t.split(" ");
  const strong = YES_PHRASE.test(t) || words.some((w) => YES_WORDS.has(w) || /^y+e+s+$/.test(w) || /^o+k+$/.test(w));
  return strong && words.every((w) => YES_WORDS.has(w) || FILLER.has(w) || /^y+e+s+$/.test(w) || /^o+k+$/.test(w));
}
