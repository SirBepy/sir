// @vitest-environment jsdom
//
// The token tracker UI is gone, so Settings > Data draws no Token history section or Rebuild button.
// It used to be hidden only by a CSS rule in the deleted mvp-hidden.css, which made it reappear.

import { describe, it, expect, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { getStorageInfo: vi.fn(async () => []) } }));
vi.mock("../src/shared/api.ts", () => ({ api }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));
vi.mock("../src/shared/confirm.ts", () => ({ askConfirm: vi.fn() }));
vi.mock("../src/shared/transport.ts", async (orig) => ({ ...(await orig()), isRemote: () => false }));

const { renderDataView } = await import("../src/views/settings/subviews/data/data.ts");

describe("Settings > Data", () => {
  it("has no Token history section", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    await renderDataView(root);
    expect(root.querySelector("#dataRebuildHistory")).toBeNull();
    expect(root.querySelector('[data-feature="token-stats"]')).toBeNull();
    expect(root.textContent).not.toContain("Token history");
    expect(root.querySelector("#dataSection")).not.toBeNull();
  });
});
