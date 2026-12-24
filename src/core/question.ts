const QUESTION_MARK = /[?？؟]$/;
/** What may trail a question mark without changing that it is the question: a closing quote or bracket, an emoji, a space. */
const TRAILING = /[\s"'”’»)\]*_`~.]+$|[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]+$/u;
/** A short note after the question, such as "(Select 1, 2, or 3)". */
const NOTE = /\s*[(\[][^()\[\]]*[)\]][.\s]*$/;

/** A reply instruction after the question, such as "Reply 1 or 2." */
const REPLY_HINT = /(?:^|\s+)(?:reply|respond|answer|select|choose|pick|type|say)\b[^?？؟]*$/i;
/** A line that only tells how to reply. */
const REPLY_LINE = /^(?:reply|respond|answer|select|choose|pick|type|say)\b[^?？؟]*$/i;
/** A bullet or numbered option line. */
const LIST_ITEM = /^(?:[-*•]|\d+[.)])\s/;

function endsInQuestion(line: string): boolean {
  let s = line.trim().replace(REPLY_HINT, "");
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(NOTE, "").replace(TRAILING, "");
  }
  return QUESTION_MARK.test(s);
}

/** True when the text ends by asking something: one of its last two non-empty lines, ignoring a trailing option list, ends in a question mark, in any script. */
export function endsWithQuestion(text: string): boolean {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean);
  while (lines.length > 1 && (LIST_ITEM.test(lines[lines.length - 1]) || REPLY_LINE.test(lines[lines.length - 1]))) lines.pop();
  return lines.slice(-2).some(endsInQuestion);
}
