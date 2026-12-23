"use client";

import { Badge, cn } from "../ui";
import { argSummary, traceLabel, toolLabel, GUARDRAIL_CODES, outcome, toolError, type ToolView } from "./parts";

/** One readable line per tool call; click to see the exact input and output. */
export function ToolTrace({ view }: { view: ToolView }) {
  const running = view.state === "input-streaming" || view.state === "input-available";
  const error = toolError(view.result) ?? (view.errorText ? { code: "ERROR", message: view.errorText } : undefined);
  const guardrail = error && GUARDRAIL_CODES.has(error.code);
  const ms = view.result?._meta?.["twiggy/ms"];
  return (
    <details className="group min-w-0 max-w-full rounded-lg border border-stone-200 bg-stone-50/70 text-base open:bg-white">
      <summary className="flex min-h-11 min-w-0 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-stone-600 select-none">
        <span className={cn("size-1.5 shrink-0 rounded-full", running ? "animate-pulse bg-amber-500" : error ? "bg-red-500" : "bg-emerald-500")} />
        <span className="shrink-0 text-base text-stone-800">{traceLabel(view.name, !running && !error)}</span>
        {view.byApp && <Badge tone="blue">by Twiggy app</Badge>}
        <span className="min-w-0 max-w-full truncate text-stone-500">{argSummary(view)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap">
          {guardrail && <Badge tone="red">guardrail: {error.code}</Badge>}
          {error && !guardrail && <Badge tone="amber">{error.code}</Badge>}
          {!error && !running && <span className="text-stone-500">{outcome(view)}</span>}
          <span className="text-stone-600 transition-transform group-open:rotate-90">›</span>
        </span>
      </summary>
      <div className="grid gap-2 border-t border-stone-200 px-2.5 py-2">
        <p className="font-mono text-base text-stone-600">
          {view.name}
          {typeof ms === "number" && <span className="tabular"> · {ms} ms</span>}
        </p>
        {error && <p className="text-red-700">{error.message}</p>}
        <pre className="max-h-40 overflow-auto rounded bg-stone-100 p-2 font-mono text-base text-stone-700">{JSON.stringify(view.input, null, 2)}</pre>
        {view.result && (
          <pre className="max-h-64 overflow-auto rounded bg-stone-100 p-2 font-mono text-base text-stone-700">
            {JSON.stringify(view.result.structuredContent ?? error ?? view.result, null, 2)}
          </pre>
        )}
      </div>
    </details>
  );
}
