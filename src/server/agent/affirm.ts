import { normalize } from "@/core/text";

/**
 * Decides, in code, whether a reply is a plain "yes" to the pending order preview.
 * Deliberately strict: any edit, question or hedge ("yes but make it two") is not a yes,
 * and goes to the model instead. English, Hinglish, and Hindi in Devanagari (voice input).
 */

const YES_WORDS = new Set([
  "yes", "yeah", "yea", "yep", "yup", "y", "ya", "sure", "ok", "okay", "okk", "k", "kk", "confirm", "confirmed",
  "correct", "right", "perfect", "great", "fine", "absolutely", "definitely", "proceed", "place", "done",
  "haan", "han", "haa", "ha", "ji", "bilkul", "theek", "thik", "thick", "chalo", "chalega",
]);

const FILLER = new Set([
  "please", "pls", "plz", "go", "ahead", "it", "the", "order", "now", "and", "that", "this", "kar", "karo",
  "kardo", "de", "dijiye", "hai", "bhai", "sir", "thanks", "thank", "you", "sounds", "good", "looks", "all", "set",
  "its", "is", "for", "with", "just", "me", "a", "my", "on", "then", "send", "book", "lets", "i", "total", "amount",
]);

/**
 * "do" is a filler only as a verb: "kar do", "de do", "do it". Otherwise it can be the number two
 * ("haan do"), which edits the order, so it stays an unknown word and the reply goes to the model.
 */
const DO_VERB = /\b(?:kar|de)\s*do\b|\bdo it\b/g;

/** Phrases that are a yes on their own, made only of filler words. */
const YES_PHRASE = /\b(go ahead|sounds good|looks good|do it|place it|place the order|place order|book it|kar do|kardo|order karo|send it|lets go)\b/;

const BLOCKERS =
  /\b(no|not|dont|nope|nah|never|wait|hold|stop|cancel|change|swap|replace|instead|but|remove|add|make|less|more|extra|without|other|another|what|why|how|which|when|where|nahi|nahin|na|mat|ruko|badlo|hatao|aur|kya|kaise)\b/;

/** Emoji that may stand in for a yes, with skin tones and joiners. */
const POSITIVE = /👍|✅|👌|🙏|\p{Emoji_Modifier}|\u{FE0F}|\u{200D}/gu;
/** Only Latin and Devanagari words are read. Any other letter, digit or emoji could be an edit ("yes нет", "ok 不要", "yes 👎"). */
const UNREADABLE = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;

/**
 * Hindi voice input arrives in Devanagari. Known words get their Latin spelling; any other word blocks.
 * A bare दो can mean "two" ("हाँ, दो"), so only the phrases कर दो and दे दो ("do it", "give it") count.
 */
const DEVANAGARI = new Map(
  Object.entries({
    "हाँ": "haan", "हां": "haan", "हा": "haan", "जी": "ji", "ठीक": "theek", "है": "hai", "बिल्कुल": "bilkul", "बिलकुल": "bilkul",
    "चलो": "chalo", "कर": "kar", "करो": "karo", "दीजिए": "dijiye", "दीजिये": "dijiye", "ऑर्डर": "order", "आर्डर": "order",
    "ओके": "ok", "यस": "yes", "प्लीज़": "please", "प्लीज": "please", "नहीं": "nahi", "नही": "nahi", "ना": "na", "मत": "mat",
    "रुको": "ruko", "पर": "but", "लेकिन": "but", "और": "aur", "क्या": "kya", "बदलो": "badlo", "हटाओ": "hatao",
  }).map(([hindi, latin]) => [hindi.normalize("NFC"), latin]),
);
const toLatin = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[।॥]/g, " ")
    .replace(/(कर|दे)\s*दो/g, (_, verb: string) => ` ${verb === "कर" ? "kar" : "de"} do `)
    .replace(/[\u0900-\u097F]+/g, (w) => ` ${DEVANAGARI.get(w) ?? "unknownword"} `);

/** An amount written as ₹2,058, Rs. 2058 or 2058 rupees (Indian or Western digit grouping). */
const AMOUNT = /(?:₹\s*|\b(?:rs|inr)\.?\s*)?\b(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.0{1,2})?(?:\s*(?:rupees|rs|inr)\b)?/gi;

/**
 * `totalInr` is the total of the summary on screen: a reply may repeat it ("Yes, I confirm the ₹2,058 order").
 * Any other number could be an edit ("yes 2"), so it still blocks.
 */
export function isAffirmation(text: string, totalInr?: number): boolean {
  const raw = (totalInr === undefined ? text : text.replace(AMOUNT, (match, digits: string) => (Number(digits.replace(/,/g, "")) === totalInr ? " " : match))).trim();
  if (!raw || raw.length > 80) return false;
  const rest = raw.replace(POSITIVE, "");
  if (UNREADABLE.test(rest.replace(/[\p{Script=Latin}\p{Script=Devanagari}0-9]/gu, ""))) return false;
  if (!/[\p{L}\p{N}]/u.test(rest)) return /👍|✅|👌|🙏/u.test(raw); // emoji only
  if (/\?\s*$/.test(raw)) return false;
  const t = normalize(toLatin(raw));
  if (!t || BLOCKERS.test(t)) return false;
  const words = t.replace(DO_VERB, " ").split(" ").filter(Boolean);
  const strong = YES_PHRASE.test(t) || words.some((w) => YES_WORDS.has(w) || /^y+e+s+$/.test(w) || /^o+k+$/.test(w));
  return strong && words.every((w) => YES_WORDS.has(w) || FILLER.has(w) || /^y+e+s+$/.test(w) || /^o+k+$/.test(w));
}
