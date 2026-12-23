"use client";

import type { UIMessage } from "ai";

import type { Alternatives, Choice } from "@/core/alternatives";
import type { Preview } from "@/core/schemas";

import { Button, cn } from "../ui";
import { Choices } from "./choices";
import { OrderTracker } from "./order-tracker";
import { toolError, toolView, type ToolView } from "./parts";
import { PreviewCard } from "./preview-card";
import { RichText } from "./rich-text";
import { ToolTrace } from "./tool-trace";

export interface MessageActions {
  /** Metadata rides with the message but never reaches the model; the server reads `swap` from it. */
  send: (text: string, metadata?: { swap: { dish_id: string } }) => void;
  edit: (prefill: string) => void;
}

function AskUser({ view, active, actions }: { view: ToolView; active: boolean; actions: MessageActions }) {
  const question = String(view.input.question ?? "");
  const options = (view.input.options as string[] | undefined) ?? [];
  return (
    <div className="grid gap-2">
      <RichText text={question} />
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <Button key={o} size="sm" variant="secondary" disabled={!active} onClick={() => actions.send(o)}>
              {o}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Message({ message, latest, stale = false, actions }: { message: UIMessage; latest: boolean; stale?: boolean; actions: MessageActions }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-br-md bg-stone-900 px-3.5 py-2 text-base text-white">
          {message.parts.map((p, i) => (p.type === "text" ? <span key={i}>{p.text}</span> : null))}
        </div>
      </div>
    );
  }
  const views = message.parts.map(toolView);
  const placedAfter = (index: number) => views.slice(index + 1).some((v) => v?.name === "place_order" && !v.result?.isError);
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-orange-100 text-base text-orange-700">✦</span>
      <div className="grid min-w-0 flex-1 gap-2 text-base text-stone-800">
        {message.parts.map((part, i) => {
          const view = views[i];
          if (part.type === "text") return part.text.trim() ? <RichText key={i} text={part.text} /> : null;
          // Only the newest message offers a swap; `latest` is also false while a turn runs.
          if (part.type === "data-alternatives") {
            const choices = part.data as Alternatives;
            return latest && <Choices key={i} choices={choices} onPick={(c: Choice) => actions.send(`Swap to ${c.name}`, { swap: { dish_id: c.dish_id } })} />;
          }
          if (!view) return null;
          const done = view.state === "output-available";
          const data = view.result?.structuredContent;
          const ok = done && !view.result?.isError && data;
          return (
            <div key={view.id} className="grid gap-2">
              {view.name !== "ask_user" && <ToolTrace view={view} />}
              {view.name === "ask_user" && <AskUser view={view} active={latest} actions={actions} />}
              {view.name === "preview_order" && ok && (
                <PreviewCard
                  preview={data as unknown as Preview}
                  active={latest && !placedAfter(i)}
                  stale={stale}
                  onConfirm={() => actions.send("Yes, place the order")}
                  onEdit={() => actions.edit("Change ")}
                />
              )}
              {view.name === "place_order" && ok && <OrderTracker orderId={String(data.order_id)} />}
              {view.name === "place_order" && toolError(view.result)?.code === "RECONFIRMATION_REQUIRED" && latest && (
                <div className={cn("flex gap-2")}>
                  <Button size="sm" onClick={() => actions.send("Yes, place it")}>
                    Yes, place it
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => actions.edit("No, ")}>
                    No, change it
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
