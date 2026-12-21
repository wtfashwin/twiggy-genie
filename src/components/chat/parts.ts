import type { UIMessage } from "ai";

export interface McpResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  _meta?: Record<string, unknown>;
}

export interface ToolView {
  id: string;
  name: string;
  state: string;
  input: Record<string, unknown>;
  result?: McpResult;
  errorText?: string;
  /** Called by Twiggy's code (the order gate), not by the model. */
  byApp: boolean;
}

export interface ToolError {
  code: string;
  message: string;
  hint?: string;
  [key: string]: unknown;
}

type Part = UIMessage["parts"][number];

export function toolView(part: Part): ToolView | undefined {
  const p = part as unknown as { type: string; toolName?: string; toolCallId: string; state: string; input?: unknown; output?: unknown; errorText?: string };
  const name = p.type === "dynamic-tool" ? p.toolName : p.type.startsWith("tool-") ? p.type.slice(5) : undefined;
  if (!name) return undefined;
  return {
    id: p.toolCallId,
    name,
    state: p.state,
    input: (p.input ?? {}) as Record<string, unknown>,
    result: p.output as McpResult | undefined,
    errorText: p.errorText,
    byApp: p.toolCallId.startsWith("code-"),
  };
}

export function toolError(result: McpResult | undefined): ToolError | undefined {
  if (!result?.isError) return undefined;
  try {
    return (JSON.parse(result.content?.[0]?.text ?? "{}") as { error?: ToolError }).error ?? { code: "ERROR", message: result.content?.[0]?.text ?? "Tool failed" };
  } catch {
    return { code: "ERROR", message: result.content?.[0]?.text ?? "Tool failed" };
  }
}

/** Refusals that come from Twiggy's guardrails (shown with a red badge in the trace). */
export const GUARDRAIL_CODES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "OUT_OF_DELIVERY_AREA",
  "CONSTRAINT_VIOLATION",
  "CART_CHANGED",
  "CONFIRMATION_NOT_FOUND",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "RECONFIRMATION_REQUIRED",
]);

export function textOf(message: UIMessage): string {
  return message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
}
