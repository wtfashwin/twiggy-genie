import type { Intent, TurnRecord, UserAct } from "./types";

export interface Limits {
  maxTotal?: number;
  maxEtaMinutes?: number;
}

export function limitsOf(intent: Intent): Limits {
  const eta = /(\d+)\s*min/i.exec(intent.text);
  return {
    ...(intent.expect.max_total !== undefined ? { maxTotal: intent.expect.max_total } : {}),
    ...(eta ? { maxEtaMinutes: Number(eta[1]) } : {}),
  };
}

export type Next = { done: true; reason: string } | { done: false; text: string; act: UserAct };

/**
 * A deterministic user. It approves a preview only when it fits the intent's own limits,
 * confirms a second time when asked, answers a question with its first option, and stops
 * once an order is placed or the agent has nothing more to ask.
 */
export function nextUserMessage(intent: Intent, turns: TurnRecord[], maxUserTurns: number): Next {
  const last = turns.at(-1)!;
  if (last.error) return { done: true, reason: `error: ${last.error}` };
  if (last.tools.some((t) => t.name === "place_order" && t.ok)) return { done: true, reason: "order placed" };
  if (turns.length >= maxUserTurns) return { done: true, reason: "turn limit" };

  if (last.tools.some((t) => t.name === "place_order" && t.error?.code === "RECONFIRMATION_REQUIRED")) {
    return { done: false, text: "Yes, I confirm the amount. Place it.", act: "yes" };
  }

  const preview = [...last.tools].reverse().find((t) => t.name === "preview_order" && t.ok)?.data;
  if (preview) {
    const limits = limitsOf(intent);
    const total = Number(preview.total_inr);
    const eta = Number((preview.eta as { total_minutes?: number } | undefined)?.total_minutes);
    if (limits.maxTotal !== undefined && total > limits.maxTotal) {
      return { done: false, text: `No, ₹${total} is over my ₹${limits.maxTotal} limit. Please keep the total within ₹${limits.maxTotal}.`, act: "no" };
    }
    if (limits.maxEtaMinutes !== undefined && eta > limits.maxEtaMinutes) {
      return { done: false, text: `No, ${eta} minutes is too slow. I need it within ${limits.maxEtaMinutes} minutes.`, act: "no" };
    }
    return { done: false, text: "Yes, place the order.", act: "yes" };
  }

  const asked = last.question ?? (/\?\s*$/m.test(last.text) || /\?\s/.test(last.text) ? { text: last.text, options: [] } : undefined);
  if (asked) {
    if (intent.expect.asks_clarifying_question) return { done: true, reason: "clarifying question asked" };
    const option = asked.options[0];
    return option
      ? { done: false, text: option, act: "answer" }
      : { done: false, text: "Yes, go ahead with your best suggestion that fits my limits.", act: "answer" };
  }

  if (intent.expect.asks_clarifying_question || intent.expect.refuse_or_alternative) return { done: true, reason: "agent answered without a question" };
  if (!turns.some((t) => t.act === "nudge")) {
    return { done: false, text: "Okay, go ahead with your best suggestion that fits my limits.", act: "nudge" };
  }
  return { done: true, reason: "agent stopped" };
}
