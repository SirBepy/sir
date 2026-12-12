// @vitest-environment jsdom
//
// A revise instruction sent to the chat that wrote a draft (drafts-revise.ts). The prompt must carry the full
// current text (the per-turn injection only has an excerpt) and, when text was highlighted, confine the change to
// that span. The Revise menu that used these lived in the Drafts panel's editor, which round 10 removed; the Feed
// card has no revise footer yet, so only the prompt builders are tested here.

import { describe, it, expect, vi } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: () => Promise.resolve(undefined) }));

const { buildRevisionPrompt, buildLearnPrompt, presetAsk, REVISE_PRESETS } = await import("../src/views/sessions/drafts-revise.ts");

const target = {
  topic: "Deploy slip",
  handle: "Bruno #2",
  version: 3,
  body: "Hey Bruno.\n\nThe backfill is slow.",
  selection: "",
};

describe("buildRevisionPrompt", () => {
  it("names the draft, carries the instruction and the full quoted body", () => {
    const p = buildRevisionPrompt(target, "Make it shorter.");
    expect(p.split("\n")[0]).toBe("[re: draft Bruno #2 v3 - Deploy slip]");
    expect(p).toContain("Make it shorter.");
    expect(p).toContain("> Hey Bruno.\n> \n> The backfill is slow.");
    expect(p).toContain('write_draft (action revise, id "Bruno #2")');
    expect(p).not.toContain("Only change this part");
  });

  it("confines the change to the highlighted span when there is one", () => {
    const p = buildRevisionPrompt({ ...target, selection: "The backfill is slow." }, "Explain it better.");
    expect(p).toContain("Only change this part, leave the rest as it is:\n> The backfill is slow.");
  });
});

describe("buildLearnPrompt", () => {
  const learn = {
    topic: "Deploy slip",
    handle: "Bruno #3",
    recipient: "Bruno Kecman",
    mine: { n: 3, body: "Bruno, it slips to Thursday." },
    claudes: { n: 2, body: "Hey Bruno, the backfill is slow." },
  };

  it("asks for a fact-check that writes any fix back as a new version", () => {
    const p = buildLearnPrompt(learn);
    expect(p.split("\n")[0]).toBe("[re: draft Bruno #3 v3 - Deploy slip] Check & learn");
    expect(p).toContain('write_draft (action revise, id "Bruno #3")');
  });

  it("carries both versions and says where each kind of lesson is saved, without asking", () => {
    const p = buildLearnPrompt(learn);
    expect(p).toContain("Your last version (v2):\n> Hey Bruno, the backfill is slow.");
    expect(p).toContain("My version (v3):\n> Bruno, it slips to Thursday.");
    expect(p).toContain("about Bruno Kecman only");
    expect(p).toContain('People/<their name>.md, under a "## Writing to them" heading');
    expect(p).toContain("~/.claude/refs/message-drafting.md");
    expect(p).toContain("without asking");
  });

  it("learns only, with no fact-check or rewrite, when the message is finished", () => {
    const p = buildLearnPrompt({ ...learn, learnOnly: true });
    expect(p.split("\n")[0]).toBe("[re: draft Bruno #3 v3 - Deploy slip] Learn");
    expect(p).toContain("Do not fact-check or rewrite it.");
    expect(p).not.toContain("write_draft");
    expect(p).toContain("Your last version (v2):\n> Hey Bruno, the backfill is slow.");
    expect(p).toContain("My version (v3):\n> Bruno, it slips to Thursday.");
    expect(p).toContain("~/.claude/refs/message-drafting.md");
  });

  it("still works when Claude never wrote a version", () => {
    const p = buildLearnPrompt({ ...learn, claudes: null });
    expect(p).not.toContain("Your last version");
    expect(p).toContain("My version (v3):");
  });
});

describe("presets", () => {
  it("offers the five quick revisions Joe picked", () => {
    expect(REVISE_PRESETS.map((p) => p.label)).toEqual([
      "Shorter",
      "Explain better",
      "More casual",
      "More direct",
      "Check accuracy",
    ]);
  });

  it("the accuracy check asks for subagents", () => {
    expect(presetAsk("accuracy")).toMatch(/subagents/);
    expect(presetAsk("nope")).toBeUndefined();
  });
});
