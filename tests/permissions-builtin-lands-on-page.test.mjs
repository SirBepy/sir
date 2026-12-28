// asserts: src/shared/chat/builtins/nav.ts
// `/permissions` opens the Permissions page itself (where an allow rule is added), not the Settings index.

import { describe, it, expect, vi } from "vitest";

const { showViewMock } = vi.hoisted(() => ({ showViewMock: vi.fn() }));
vi.mock("../src/shared/navigation.ts", () => ({ showView: showViewMock }));

const { showPermissions, showConfig } = await import("../src/shared/chat/builtins/nav.ts");

describe("/permissions", () => {
  it("lands on the Permissions settings page", () => {
    showViewMock.mockClear();
    showPermissions({ name: "permissions", args: "" }, {});
    expect(showViewMock).toHaveBeenCalledWith("settings-permissions");
  });

  it("/config still opens the Settings index", () => {
    showViewMock.mockClear();
    showConfig({ name: "config", args: "" }, {});
    expect(showViewMock).toHaveBeenCalledWith("settings");
  });
});
