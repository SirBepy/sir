// Role meta for Settings > Accounts & models: label, blurb and icon per kind of
// work, keyed by the same plain kind string the daemon's routing rules use
// (`routing::CHAT_KINDS` and `subchats::kind::KINDS`). main_chat and new_chat are the chats Joe talks to;
// the other eleven are the chat kinds a sub can be.
// The eleven job entries take their label and icon from the shared kinds table
// (`chat-kinds.ts`) so a rename there reaches this page; only the blurb is local.
// Keep the keys equal to the daemon's list, since a kind it does not know has no rule.

import { CHAT_KIND_INFO, type ChatKind } from "./chat/chat-kinds";

export type RoutingGroupId = "chats" | "jobs";

export interface RoutingKindMeta {
  id: string;
  group: RoutingGroupId;
  label: string;
  blurb: string;
  /** Phosphor classes, weight included. */
  icon: string;
}

function jobKind(id: ChatKind, blurb: string): RoutingKindMeta {
  const info = CHAT_KIND_INFO[id];
  return { id, group: "jobs", label: info.label, blurb, icon: `ph ph-${info.icon}` };
}

export const ROUTING_KINDS: readonly RoutingKindMeta[] = [
  { id: "main_chat", group: "chats", label: "Main chat", blurb: "The chat you talk to", icon: "ph ph-chat-circle-dots" },
  { id: "new_chat", group: "chats", label: "New chat", blurb: "A chat you start yourself", icon: "ph ph-chat-circle-text" },
  jobKind("talk", "Answers, changes nothing"),
  jobKind("plan", "Reads the code, drafts the steps"),
  jobKind("build", "Test first, then code, commit"),
  jobKind("review", "Reads the diff, writes findings"),
  jobKind("release", "Bump, gate, tag, publish"),
  jobKind("fix", "Reproduce, find the cause, fix"),
  jobKind("gate", "Rebase, run the pipeline, merge"),
  jobKind("test", "Writes the cases, runs them"),
  jobKind("triage", "Sorts what is open by cost"),
  jobKind("research", "Collects and cross-checks sources"),
  jobKind("errand", "Does one thing, reports"),
];

export const ROUTING_KIND_GROUPS: ReadonlyArray<{ id: RoutingGroupId; title: string }> = [
  { id: "chats", title: "Chats you talk to" },
  { id: "jobs", title: "Jobs subs do" },
];

export function routingKind(id: string): RoutingKindMeta | undefined {
  return ROUTING_KINDS.find((k) => k.id === id);
}

/** Only a job a sub does can be raised or lowered by the main chat, so only these get the range controls. */
export function isJobKind(id: string): boolean {
  return routingKind(id)?.group === "jobs";
}
