import type { GroupView } from "@/core/schemas";

import { ApiError } from "./api";

/** A page to return to after signing in: a path on this site, never another address. */
export function safeNextPath(value: string | null | undefined): string | undefined {
  return value && value.length <= 300 && /^\/(?![/\\])[^\\\s\u0000-\u001f]*$/.test(value) ? value : undefined;
}

export const nextQuery = (path: string): string => `next=${encodeURIComponent(path)}`;

/** What the person is told when joining did not work. A wrong, old, replaced or closed link all read the same. */
export function joinProblem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "GROUP_NOT_FOUND") return "This link is no longer valid. Ask the host for a new one.";
    if (error.code === "GROUP_FULL") return "This group order is full.";
    if (error.code === "ALREADY_IN_GROUP") return "You are already in a group order. Leave it in the chat first, then open this link again.";
    return error.message;
  }
  return "That did not go through. Check your connection and try again.";
}

export interface JoinDeps {
  post: (path: string, body: unknown) => Promise<{ group: GroupView }>;
  /** Moves on to the chat, replacing this page in the history so the code does not stay in the address bar. */
  leave: (path: string) => void;
}

/** Joins with the code in the request body, only when called (a click), and moves to the chat on success. */
export async function joinGroupOrder(code: string, deps: JoinDeps, joined: (group: GroupView) => void): Promise<string | undefined> {
  try {
    const { group } = await deps.post("/api/groups/join", { code });
    joined(group);
    deps.leave("/chat");
    return undefined;
  } catch (error) {
    return joinProblem(error);
  }
}

/** "Hema's group order with 2 people", from the join response: the host's name is shown only after joining. */
export function joinedLine(group: GroupView): string {
  const host = group.members.find((m) => m.role === "host")?.name ?? "the host";
  return `You joined ${host}'s group order with ${group.members.length} ${group.members.length === 1 ? "person" : "people"}.`;
}
