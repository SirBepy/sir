// asserts: src/views/sessions/preview-pick.ts
//
// `list_previews` is newest first, so a slug two chats pushed resolves to the FIRST match,
// never the last (which is the oldest page).

import { describe, it, expect } from "vitest";
import { pickPreview } from "../src/views/sessions/preview-pick.ts";

const P = (id, slug, session_id) => ({ id, slug, session_id, version: 1 });

describe("pickPreview", () => {
  const list = [P("new", "page", "other"), P("mid", "page", "asker"), P("old", "page", "other"), P("x", "else", "asker")];

  it("takes the newest page of the slug when no chat is named", () => {
    expect(pickPreview(list, "page")?.id).toBe("new");
  });

  it("prefers the asker's own newest page, then the newest of anyone", () => {
    expect(pickPreview(list, "page", "asker")?.id).toBe("mid");
    expect(pickPreview(list, "page", "nobody")?.id).toBe("new");
  });

  it("finds nothing for an unknown slug or a list that is not an array", () => {
    expect(pickPreview(list, "none")).toBeUndefined();
    expect(pickPreview(null, "page")).toBeUndefined();
  });
});
