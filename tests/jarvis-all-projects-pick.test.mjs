// asserts: src/views/sessions/chat-dashboard/open-project.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts

// Joe, 2026-12-29: "I need to be able to reopen projects that are closed". The Projects card lists only projects with
// a chat doing something, so "All projects" is the only way to a put-away one: it must land on the project's page
// (whose "Open main chat" reopens it), not on a new-chat draft.

import { describe, it, expect, vi, beforeEach } from "vitest";

const pickProject = vi.fn();
const openProjectDashboard = vi.fn();
const openChatById = vi.fn();
const showToast = vi.fn();

vi.mock("../src/views/sessions/project-picker", () => ({ pickProject }));
vi.mock("../src/views/sessions/session-controls", () => ({ openProjectDashboard, openChatById }));
vi.mock("../src/shared/toast", () => ({ showToast }));
vi.mock("../src/views/sessions/state", () => ({ state: { sessions: [] } }));

const { pickAndOpenProject } = await import("../src/views/sessions/chat-dashboard/open-project.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("All projects picks a project and opens its page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens the dashboard page of the picked project", async () => {
    pickProject.mockResolvedValue({ path: "C:/p/zirt", name: "zirt" });
    await pickAndOpenProject();
    await flush();
    expect(openProjectDashboard).toHaveBeenCalledWith("C:/p/zirt", null);
    expect(openChatById).not.toHaveBeenCalled();
  });

  it("does nothing when the picker is dismissed", async () => {
    pickProject.mockResolvedValue(null);
    await pickAndOpenProject();
    await flush();
    expect(openProjectDashboard).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("says so for a project on another machine instead of doing nothing", async () => {
    pickProject.mockResolvedValue({ path: "/Users/j/p", name: "p", machineId: "mac" });
    await pickAndOpenProject();
    await flush();
    expect(openProjectDashboard).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
