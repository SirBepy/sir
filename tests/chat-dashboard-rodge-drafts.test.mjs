// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/rodge-drafts-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/rodge-list.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/views/sessions/chat-dashboard/feed-html.ts

// Round 10 of the living topic cards: rodge's waiting Gmail drafts are Feed cards now that the Drafts panel that listed
// them is gone. A pointer row (ids and headers) becomes one draft-kind row keyed `rodge:<id>`; the text is never in it.
// And no draft card draws a control that does nothing: every data-act a draft card draws is one the Feed handles.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel) => readFileSync(join(process.cwd(), "src/views/sessions/chat-dashboard", rel), "utf8");

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const transport = vi.hoisted(() => ({ remote: false }));
vi.mock("../src/shared/transport.ts", async (orig) => ({ ...(await orig()), isRemote: () => transport.remote }));

const { rodgeCandidates, rodgeKey, rodgeIdOfKey, rodgeTitle, rodgeLine } = await import("../src/shared/chat/dashboard/rodge-drafts-model.ts");
const { feedCandidates, deriveFeed } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { buildFeed } = await import("../src/shared/chat/dashboard/feed-model.ts");
const { draftBodyHtml } = await import("../src/views/sessions/chat-dashboard/feed-draft-html.ts");
const { readRodgeDrafts, forgetRodgeDrafts } = await import("../src/views/sessions/chat-dashboard/rodge-list.ts");

const pointer = (id, over = {}) => ({ id, kind: "reply", inbox: "joe@example.com", created_at: "2026-12-12T10:00:00Z", subject: "Ponuda 4471", sender: "Marta Horvat", ...over });

describe("a rodge draft as a Feed row", () => {
  it("is one draft-kind row keyed rodge:<id>, titled by its subject and with the sender as who it is for", () => {
    const [c] = rodgeCandidates([pointer("a")]);
    expect(c).toMatchObject({ key: "rodge:a", kind: "draft", verdict: "Ponuda 4471", text: "Reply to Marta Horvat, not sent", rodgeId: "a", draftRecipient: "Marta Horvat", cleared: null });
    expect(c.writer).toEqual({ id: null, name: "rodge", own: false });
  });

  it("names a new mail and a reply with no subject plainly, and a new mail has no recipient", () => {
    const [n] = rodgeCandidates([pointer("n", { kind: "new", subject: null, sender: null })]);
    expect(n.verdict).toBe("New mail");
    expect(n.text).toBe("New mail, not sent");
    expect(n.draftRecipient).toBeUndefined();
    expect(rodgeTitle({ kind: "reply", subject: "  " })).toBe("Reply");
    expect(rodgeLine({ kind: "reply", sender: null })).toBe("Reply, not sent");
  });

  it("lists newest first and a pointer sent twice once, and ignores a row with no id", () => {
    const list = rodgeCandidates([pointer("old", { created_at: "2026-12-10T10:00:00Z" }), pointer("new"), pointer("new"), { ...pointer("x"), id: "" }, undefined]);
    expect(list.map((c) => c.key)).toEqual(["rodge:new", "rodge:old"]);
    expect(rodgeCandidates(undefined)).toEqual([]);
  });

  it("round-trips the key, and a key of anything else has no rodge id", () => {
    expect(rodgeIdOfKey(rodgeKey("abc"))).toBe("abc");
    expect(rodgeIdOfKey("draft:abc")).toBeNull();
    expect(rodgeIdOfKey("rodge:")).toBeNull();
  });

  it("joins the Feed's candidates and live rows, with no text of the mail in them", () => {
    const input = { messages: [], plans: [], rodgeDrafts: [pointer("a"), pointer("b", { kind: "new", subject: null, sender: null })] };
    const cands = feedCandidates({ input, lastJoe: -1 });
    expect(cands.map((c) => c.key).sort()).toEqual(["rodge:a", "rodge:b"]);
    const state = deriveFeed({ input, lastJoe: -1 });
    expect(state.live.map((r) => r.key).sort()).toEqual(["rodge:a", "rodge:b"]);
    expect(JSON.stringify(state.live)).not.toContain("Pozdrav");
  });

  it("leaves with its pointer: a sent mail is no longer listed, so no card stays", () => {
    const state = deriveFeed({ input: { messages: [], plans: [], rodgeDrafts: [] }, lastJoe: -1 });
    expect(state).toBeNull();
  });

  it("a dismissed one goes to History like any card, and comes back when restored", () => {
    const input = { messages: [], plans: [], rodgeDrafts: [pointer("a")] };
    const cands = feedCandidates({ input, lastJoe: -1 });
    const gone = buildFeed(cands, { dismissed: new Set(["rodge:a"]), restored: new Set(), recaps: [] });
    expect(gone.live).toEqual([]);
    expect(gone.hidden.map((r) => r.key)).toEqual(["rodge:a"]);
  });
});

describe("a rodge card's body", () => {
  const plain = (s) => s;
  const row = (over = {}) => ({ ...rodgeCandidates([pointer("a")])[0], ...over });

  it("closed it draws one line and Open, opened it draws only the node the editor mounts in", () => {
    const closed = draftBodyHtml(row(), null, false, plain);
    expect(closed).toContain("Reply to Marta Horvat, not sent");
    expect(closed).toContain('data-act="fd-dr-open"');
    const open = draftBodyHtml(row(), null, true, plain);
    expect(open).toContain('class="fd-dr-rodge" data-rodge-id="a"');
    expect(open).not.toContain("<button");
  });

  it("escapes what rodge wrote about the mail", () => {
    const evil = row({ text: '<img src=x onerror="1">', draftRecipient: "<b>Marta" });
    const html = draftBodyHtml(evil, null, false, plain);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Marta");
  });
});

describe("no dead click target on a draft card", () => {
  // A control that names an action the Feed does not handle would be a button that does nothing.
  const feedCard = read("feed-card.ts");
  const handled = new Set([...feedCard.matchAll(/case "(fd-[a-z-]+)"/g)].map((m) => m[1]));

  const actsIn = (html) => [...html.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);

  it("every data-act the draft markup writes is handled by the Feed", () => {
    for (const file of ["feed-draft-html.ts", "feed-html.ts"]) {
      const src = read(file);
      for (const act of actsIn(src)) if (act.startsWith("fd-")) expect(handled.has(act), `${file} draws data-act="${act}" that feed-card.ts does not handle`).toBe(true);
    }
  });

  it("the markup never names the Drafts panel's opener again", () => {
    for (const file of ["feed-draft-html.ts", "feed-html.ts", "feed-draft-card.ts", "feed-card.ts"]) {
      const src = read(file);
      expect(src, file).not.toContain('"fd-drafts"');
      expect(src, file).not.toContain("Open in Drafts");
    }
  });
});

describe("the rodge list read", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    transport.remote = false;
    forgetRodgeDrafts();
  });

  it("answers the pointer rows, once for readers inside the freshness window", async () => {
    invokeMock.mockResolvedValue({ drafts: [pointer("a")] });
    const [a, b] = await Promise.all([readRodgeDrafts(), readRodgeDrafts()]);
    expect(a).toEqual([pointer("a")]);
    expect(b).toEqual(a);
    await readRodgeDrafts();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("rodge_drafts_list", {}, { background: true });
  });

  it("reads again when forced", async () => {
    invokeMock.mockResolvedValue({ drafts: [] });
    await readRodgeDrafts();
    await readRodgeDrafts(true);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("answers null, not an empty list, when rodge cannot be asked, so a caller can keep an open card", async () => {
    invokeMock.mockRejectedValue(new Error("rodge is not reachable"));
    expect(await readRodgeDrafts()).toBeNull();
  });

  it("a forced read waits for the one running and then asks again, so a send's own refresh never gets the list from before it", async () => {
    let release;
    invokeMock.mockImplementationOnce(() => new Promise((res) => { release = () => res({ drafts: [pointer("a")] }); }));
    invokeMock.mockImplementationOnce(() => Promise.resolve({ drafts: [] }));
    const running = readRodgeDrafts();
    const forced = readRodgeDrafts(true);
    const forcedToo = readRodgeDrafts(true);
    release();
    expect(await running).toEqual([pointer("a")]);
    expect(await forced).toEqual([]);
    expect(await forcedToo).toEqual([]);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("never asks from a phone: the method has no phone route", async () => {
    transport.remote = true;
    expect(await readRodgeDrafts()).toEqual([]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("treats an answer of the wrong shape as nothing waiting", async () => {
    invokeMock.mockResolvedValue({ nope: 1 });
    expect(await readRodgeDrafts()).toEqual([]);
  });
});
