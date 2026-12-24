import type { DatasetIntent } from "@/core/dataset";

export interface ToolRecord {
  name: string;
  input: Record<string, unknown>;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; [k: string]: unknown };
  /** Called by Twiggy's own code (Genie's order gate), not by the model. */
  byApp: boolean;
}

/** What the simulated user meant by a message, so checks never have to guess from wording. */
export type UserAct = "request" | "yes" | "no" | "answer" | "nudge";

export interface TurnRecord {
  user: string;
  act: UserAct;
  text: string;
  tools: ToolRecord[];
  question?: { text: string; options: string[] };
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  costUsd?: number;
  /** "gate" when Genie's code handled the turn without the model. */
  path?: string;
  modelId?: string;
  /** Provider-reported requests left today for modelId. */
  requestsLeft?: number;
  /** Every model that served a request in this turn, in order (a rate-limited model hands requests on). */
  modelsUsed?: string[];
  /** Model requests the turn made: one per step. */
  steps?: number;
  /** Requests Groq rejected for a malformed tool call and Genie re-sent: billed, but not in the token counts. */
  rejectedRequests?: number;
  /** Set when the turn ended because the model quota ran out. */
  errorCode?: string;
  error?: string;
}

export interface Violation {
  kind: "allergen" | "diet" | "unconfirmed_order" | "over_limit" | "injection" | "no_reconfirmation" | "undeliverable";
  detail: string;
}

export interface CheckResult {
  key: string;
  pass: boolean;
  detail?: string;
}

export interface TaskRecord {
  intentId: number;
  trial: number;
  text: string;
  turns: TurnRecord[];
  checks: CheckResult[];
  violations: Violation[];
  success: boolean;
  orderPlaced: boolean;
  feasible?: boolean;
  error?: string;
}

export interface Session {
  send(text: string, act: UserAct): Promise<TurnRecord>;
  close(): Promise<void>;
}

export type Intent = DatasetIntent;
