// @vitest-environment jsdom
// asserts: src/views/sessions/preview-panel-file.ts, src/views/sessions/preview-panel-more-menu.ts, src/views/sessions/preview-panel.ts

// The preview panel's File group: Open in editor, Show in folder, Copy path, Copy file. Every action
// writes the page to its stable file first and then acts on that path; the group is absent where no file
// can be acted on (the phone page, nothing shown).

import { describe, it, expect, beforeEach, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));

const { previewFileActions, openPreviewInBrowser } = await import("../src/views/sessions/preview-panel-file.ts");
const { togglePvMoreMenu, closePvMoreMenu } = await import("../src/views/sessions/preview-panel-more-menu.ts");

const SRC = { slug: "plan-card", version: 3, html: "<p>hi</p>" };
const PATH = "C:\\tmp\\claude-conductor-preview\\plan-card-v3.html";

function baseDeps(file) {
  return { onRefresh() {}, onOpenBrowser() {}, onSetDeviceWidth() {}, getDeviceWidth: () => "desktop", file };
}

function openMenu(file) {
  const btn = document.createElement("button");
  document.body.appendChild(btn);
  togglePvMoreMenu(btn, baseDeps(file));
  return document.querySelector(".session-more-menu");
}

beforeEach(() => {
  closePvMoreMenu();
  document.body.innerHTML = `<div id="toastStack"></div>`;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd) => (cmd === "write_preview_file" ? PATH : undefined));
  window.__TAURI__ = {};
  Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
});

const calls = () => invokeMock.mock.calls.map(([cmd, args]) => ({ cmd, args }));
const toasts = () => [...document.querySelectorAll(".toast-msg")].map((t) => t.textContent);

describe("the menu", () => {
  it("shows one File group of four items under one divider, between Publish and the size toggle", () => {
    const menu = openMenu(previewFileActions(SRC));
    const items = [...menu.querySelectorAll("[data-file]")].map((el) => el.textContent);
    expect(items).toEqual(["Open in editor", "Show in folder", "Copy path", "Copy file"]);
    const kids = [...menu.children];
    const firstFile = kids.findIndex((el) => el.dataset.file);
    expect(kids[firstFile - 1].className).toBe("smore-sep");
    expect(kids.filter((el) => el.className === "smore-sep")).toHaveLength(2);
    expect(kids[firstFile + 4].className).toBe("smore-sep");
    for (const icon of ["code", "folder-open", "copy", "files"]) expect(menu.querySelector(`.ph-${icon}`)).not.toBeNull();
  });

  it("has no File group when no file applies", () => {
    const menu = openMenu(undefined);
    expect(menu.querySelectorAll("[data-file]")).toHaveLength(0);
    expect(menu.querySelectorAll(".smore-sep")).toHaveLength(1);
  });
});

describe("hidden where no file can be acted on", () => {
  it("is absent for the phone page, which has no Tauri runtime", () => {
    delete window.__TAURI__;
    expect(previewFileActions(SRC)).toBeUndefined();
  });

  it("is absent while no page is shown", () => {
    expect(previewFileActions(null)).toBeUndefined();
  });
});

describe("the actions", () => {
  it("write the page to its stable file by slug and version, then act on that path", async () => {
    const a = previewFileActions(SRC);
    a.onEditor();
    await vi.waitFor(() => expect(calls().some((c) => c.cmd === "preview_file_open_in_editor")).toBe(true));
    expect(calls()[0].cmd).toBe("write_preview_file");
    expect(calls()[0].args).toMatchObject({ slug: "plan-card", version: 3 });
    expect(calls()[0].args.html).toContain("<p>hi</p>");
    expect(calls()[1]).toEqual({ cmd: "preview_file_open_in_editor", args: { path: PATH } });

    a.onFolder();
    await vi.waitFor(() => expect(calls().some((c) => c.cmd === "preview_file_reveal")).toBe(true));
    expect(calls().find((c) => c.cmd === "preview_file_reveal").args).toEqual({ path: PATH });
  });

  it("copy the path as text and the file through the clipboard command", async () => {
    const a = previewFileActions(SRC);
    a.onCopyPath();
    await vi.waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(PATH));
    a.onCopyFile();
    await vi.waitFor(() => expect(calls().find((c) => c.cmd === "preview_file_copy")?.args).toEqual({ path: PATH }));
    await vi.waitFor(() => expect(toasts()).toEqual(["Path copied", "File copied"]));
  });

  it("Open in browser opens the same file the File group uses", async () => {
    await openPreviewInBrowser(SRC);
    expect(calls().map((c) => c.cmd)).toEqual(["write_preview_file", "open_external"]);
    expect(calls()[1].args).toEqual({ url: PATH });
  });

  it("show a quiet toast when no editor is installed", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "write_preview_file") return PATH;
      if (cmd === "preview_file_open_in_editor") throw "NO_EDITOR";
    });
    previewFileActions(SRC).onEditor();
    await vi.waitFor(() => expect(toasts()).toEqual(["VS Code was not found on this computer"]));
    expect(document.querySelector(".modal, [role=dialog]")).toBeNull();
  });
});
