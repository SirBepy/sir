// @vitest-environment jsdom
// asserts: src/views/settings/subviews/remote-access/offload-section.ts
// The "Offload research and test subs" switch (pc-1782), now on Remote access beside the paired
// machines it sends subs to: off until Joe turns it on, writes the `offloadReadOnlySubs` settings key
// the daemon reads (subchats::remote::offload), and is absent on the phone, which has no machines
// to offload to and cannot write that key.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "lit-html";

let stored = {};
const updateSettings = vi.fn(async (fn) => {
  stored = fn(stored);
  return stored;
});
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => stored }));
vi.mock("../src/shared/settings-update.ts", () => ({ updateSettings }));
let remote = false;
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => remote }));

const { offloadSectionTemplate, wireOffload } = await import(
  "../src/views/settings/subviews/remote-access/offload-section.ts"
);

function mount() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  render(offloadSectionTemplate(), root);
  wireOffload(root);
  return root;
}

beforeEach(() => {
  remote = false;
  stored = {};
  updateSettings.mockClear();
  document.body.innerHTML = "";
});

describe("offload research and test subs switch", () => {
  it("is off by default", () => {
    const box = mount().querySelector("#chatDefaultsOffload");
    expect(box).not.toBeNull();
    expect(box.checked).toBe(false);
  });

  it("shows the stored value, and only a true one counts", () => {
    stored = { offloadReadOnlySubs: true };
    expect(mount().querySelector("#chatDefaultsOffload").checked).toBe(true);
    document.body.innerHTML = "";
    stored = { offloadReadOnlySubs: "yes" };
    expect(mount().querySelector("#chatDefaultsOffload").checked).toBe(false);
  });

  it("writes the key the daemon reads, both ways, keeping the rest of the settings", async () => {
    stored = { keep: 1 };
    const box = mount().querySelector("#chatDefaultsOffload");
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(stored.offloadReadOnlySubs).toBe(true));
    expect(stored.keep).toBe(1);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(stored.offloadReadOnlySubs).toBe(false));
  });

  it("is not drawn on the phone", () => {
    remote = true;
    expect(mount().querySelector("#chatDefaultsOffload")).toBeNull();
  });
});
