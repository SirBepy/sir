// @vitest-environment jsdom

// A repo group's main chat swaps the merged git chip for ONE combined chip: the
// commits to push and pull summed over every repo, opening a per-repo table. A chat
// that is not a group's main chat keeps the chip it always had.

import { describe, it, expect, vi, beforeEach } from "vitest";

const ipcMock = { impl: async () => null };
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn((cmd, args) => ipcMock.impl(cmd, args)),
}));

const openInCodeMode = vi.fn();
vi.mock("../src/shared/chat/code-mode-bridge.ts", () => ({ openInCodeMode: (t) => openInCodeMode(t) }));

const { SessionStatusbar } = await import("../src/views/sessions/session-statusbar.ts");
const { initialRepoId } = await import("../src/views/sessions/group-git-popover.ts");
const { gitInfoCache } = await import("../src/views/sessions/session-statusbar-helpers.ts");
const { groupGitSpecFor } = await import("../src/views/sessions/group-git-resolve.ts");
const { setCachedRepoGroups } = await import("../src/shared/repo-groups.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };

const REPOS = [
  { id: "p1", name: "zng-app", path: "C:\\Projects\\zng-app" },
  { id: "p2", name: "zng-api", path: "C:\\Projects\\zng-api" },
  { id: "p3", name: "zng-admin", path: "C:\\Projects\\zng-admin" },
];
const SPEC = { name: "Zirtue", repos: REPOS };

const GIT = {
  "C:\\Projects\\zng-app": { branch: "develop", repo: "zng-app", ahead: 2, behind: 0, sha: "a", insertions: null, deletions: null },
  "C:\\Projects\\zng-api": { branch: "main", repo: "zng-api", ahead: 1, behind: 1, sha: "b", insertions: null, deletions: null },
  "C:\\Projects\\zng-admin": { branch: "main", repo: "zng-admin", ahead: 0, behind: 0, sha: "c", insertions: null, deletions: null },
};
const DIRTY = { "C:\\Projects\\zng-app": ["a.ts", "b.ts"], "C:\\Projects\\zng-api": [], "C:\\Projects\\zng-admin": [] };

let historyCalls = [];
const SHORT = { "C:\\Projects\\zng-app": "app", "C:\\Projects\\zng-api": "api", "C:\\Projects\\zng-admin": "admin" };
const TS = 1700000000n;

function wire(git = GIT) {
  historyCalls = [];
  ipcMock.impl = async (cmd, args) => {
    if (cmd === "get_git_info") return git[args.cwd] ?? null;
    if (cmd === "get_git_dirty") return DIRTY[args.cwd] ?? [];
    if (cmd === "session_live_cwd") return args.fallback;
    if (cmd === "get_commit_history") {
      historyCalls.push(args);
      const p = SHORT[args.cwd];
      return {
        entries: [
          { short_sha: `${p}0001`, message: `${p} newest`, pushed: p !== "app", timestamp: TS },
          { short_sha: `${p}0002`, message: `${p} older`, pushed: true, timestamp: TS - 86400n },
        ],
        has_more: false,
        has_upstream: true,
      };
    }
    return null;
  };
}

function mount(groupGit) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const sb = new SessionStatusbar(el, null, [["git"]], { sessionId: "s", cwd: REPOS[0].path, groupGit });
  return sb;
}

beforeEach(() => {
  document.body.innerHTML = "";
  gitInfoCache.clear();
  wire();
});

describe("group git chip", () => {
  it("sums commits to push and pull over every repo into one chip", async () => {
    const sb = mount(SPEC);
    await settle();
    // Beside the model and effort chip every desktop bar carries.
    const chips = document.querySelectorAll(".sb-chip:not(.sb-model-effort)");
    expect(chips).toHaveLength(1);
    expect(chips[0].classList.contains("sb-group-git-btn")).toBe(true);
    const segs = [...document.querySelectorAll(".sb-git-seg")].map((s) => s.textContent.trim());
    expect(segs).toEqual(["Zirtue", "\u21913", "\u21931"]);
    // The repo's own branch chip is gone: none of its branch names shows in the bar.
    expect(document.querySelector(".sb-git-branch-seg")).toBeNull();
    sb.destroy();
  });

  it("says in sync when no repo has anything to push or pull", async () => {
    wire(Object.fromEntries(Object.entries(GIT).map(([k, v]) => [k, { ...v, ahead: 0, behind: 0 }])));
    const sb = mount(SPEC);
    await settle();
    expect(document.querySelector(".sb-group-git-sync")?.textContent.trim()).toBe("Zirtue in sync");
    sb.destroy();
  });

  it("opens with the repos on the left and the commits of the repo to push on the right", async () => {
    const sb = mount(SPEC);
    await settle();
    document.querySelector(".sb-group-git-btn").click();
    await settle();
    // A row per repo: the name, its counts, the branch under them.
    const rows = [...document.querySelectorAll(".gg-split .gg-rrow")].map((r) => [
      r.querySelector(".gg-repo").textContent,
      r.querySelector(".gg-rn").textContent,
      r.querySelector(".gg-rbr").textContent.trim(),
    ]);
    expect(rows).toEqual([
      ["zng-app", "\u21912 \u00b7 2 changed", "develop"],
      ["zng-api", "\u21911 \u00b7 \u21931", "main"],
      ["zng-admin", "", "main"],
    ]);
    // A repo with nothing to do is muted, not hidden.
    expect(document.querySelectorAll(".gg-rrow.is-clean")).toHaveLength(1);
    expect(document.querySelector(".gg-rrow.is-clean .gg-repo").textContent).toBe("zng-admin");
    // It opens on the first repo with something to push, and its commits fill the right side.
    expect(document.querySelector(".gg-rrow.is-on .gg-repo").textContent).toBe("zng-app");
    expect(document.querySelector(".gg-main .cp-header").textContent).toContain("Commits \u2014 zng-app");
    expect(document.querySelector(".gg-main .cp-header .gg-hsub").textContent).toBe("\u21912 \u00b7 2 changed");
    const commits = [...document.querySelectorAll(".gg-main .cp-row")].map((r) => [r.dataset.sha, r.classList.contains("unpushed")]);
    expect(commits).toEqual([["app0001", true], ["app0002", false]]);
    // A second click closes it.
    document.querySelector(".sb-group-git-btn").click();
    expect(document.querySelector(".gg-popover")).toBeNull();
    sb.destroy();
  });

  it("clicking another repo shows that repo's commits and keeps the others' counts", async () => {
    const sb = mount(SPEC);
    await settle();
    document.querySelector(".sb-group-git-btn").click();
    await settle();
    document.querySelector('.gg-rrow[data-repo="p3"]').click();
    await settle();
    expect(document.querySelector(".gg-rrow.is-on .gg-repo").textContent).toBe("zng-admin");
    expect(document.querySelector(".gg-main .cp-header").textContent).toContain("Commits \u2014 zng-admin");
    expect([...document.querySelectorAll(".gg-main .cp-row")].map((r) => r.dataset.sha)).toEqual(["admin0001", "admin0002"]);
    // The commit list asked the daemon for that repo's folder, nothing grouped on the client.
    expect(historyCalls.map((c) => c.cwd)).toEqual([REPOS[0].path, REPOS[2].path]);
    expect(document.querySelector('.gg-rrow[data-repo="p1"] .gg-rn').textContent).toBe("\u21912 \u00b7 2 changed");
    sb.destroy();
  });

  it("a commit row of the group popover opens nothing, only its copy buttons act", async () => {
    const sb = mount(SPEC);
    await settle();
    document.querySelector(".sb-group-git-btn").click();
    await settle();
    const row = document.querySelector(".gg-main .cp-row");
    expect(row.classList.contains("is-static")).toBe(true);
    expect(row.getAttribute("role")).toBeNull();
    // Not a tab stop either: only the copy buttons are focusable.
    expect(row.getAttribute("tabindex")).toBeNull();
    row.click();
    expect(openInCodeMode).not.toHaveBeenCalled();
    expect(document.querySelector(".gg-popover")).not.toBeNull();
    sb.destroy();
  });

  it("opens on the first repo with changes when nothing is to push, else the first repo", async () => {
    const quiet = (extra) => Object.fromEntries(Object.entries(GIT).map(([k, v]) => [k, { ...v, ahead: 0, behind: 0, ...(extra[k] ?? {}) }]));
    expect(initialRepoId([{ id: "a", info: { ahead: 0, behind: 0 }, dirty: 0 }, { id: "b", info: { ahead: 0, behind: 2 }, dirty: 0 }])).toBe("b");
    expect(initialRepoId([{ id: "a", info: { ahead: 0, behind: 0 }, dirty: 0 }, { id: "b", info: { ahead: 0, behind: 0 }, dirty: 0 }])).toBe("a");
    expect(initialRepoId([{ id: "a", info: { ahead: 0, behind: 0 }, dirty: 1 }, { id: "b", info: { ahead: 3, behind: 0 }, dirty: 0 }])).toBe("b");
    expect(initialRepoId([])).toBeNull();
    wire(quiet({}));
    const sb = mount(SPEC);
    await settle();
    document.querySelector(".sb-group-git-btn").click();
    await settle();
    // zng-app has two uncommitted files, so it is the first with changes.
    expect(document.querySelector(".gg-rrow.is-on .gg-repo").textContent).toBe("zng-app");
    sb.destroy();
  });

  it("a refresh while open patches the counts and keeps the picked repo and its list", async () => {
    const sb = mount(SPEC);
    await settle();
    document.querySelector(".sb-group-git-btn").click();
    await settle();
    document.querySelector('.gg-rrow[data-repo="p2"]').click();
    await settle();
    const list = document.querySelector(".gg-main .cp-list");
    expect(list).not.toBeNull();
    // The repo list is rebuilt on a refresh, so a focused row must land on the new one.
    document.querySelector('.gg-rrow[data-repo="p2"]').focus();
    const API = REPOS[1].path;
    const before = document.querySelector('.gg-rrow[data-repo="p2"]');
    gitInfoCache.clear();
    wire({ ...GIT, [API]: { ...GIT[API], ahead: 5, behind: 0 } });
    sb.refreshGit();
    await settle();
    expect(document.querySelector(".gg-main .cp-list")).toBe(list);
    expect(document.querySelector(".gg-rrow.is-on .gg-repo").textContent).toBe("zng-api");
    // The counts are the new ones, in the row and under the commits' header.
    expect(document.querySelector('.gg-rrow[data-repo="p2"] .gg-rn').textContent).toBe("↑5");
    expect(document.querySelector(".gg-main .gg-hsub").textContent).toBe("↑5");
    const after = document.querySelector('.gg-rrow[data-repo="p2"]');
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
    // The wire() above reset the call log; the list was not read again.
    expect(historyCalls).toEqual([]);
    sb.destroy();
  });


  it("leaves a chat that is not a group's main chat on the single-repo chip", async () => {
    const sb = mount(null);
    await settle();
    expect(document.querySelector(".sb-group-git-btn")).toBeNull();
    const segs = [...document.querySelectorAll(".sb-git-seg")].map((s) => s.textContent.trim());
    expect(segs).toEqual(["develop", "\u21912"]);
    sb.destroy();
  });

  it("a repo with no upstream adds nothing to the sums", async () => {
    wire({ ...GIT, "C:\\Projects\\zng-api": { ...GIT["C:\\Projects\\zng-api"], ahead: null, behind: null } });
    const sb = mount(SPEC);
    await settle();
    const segs = [...document.querySelectorAll(".sb-git-seg")].map((s) => s.textContent.trim());
    expect(segs).toEqual(["Zirtue", "\u21912"]);
    sb.destroy();
  });
});

describe("groupGitSpecFor", () => {
  const projects = REPOS.map((r) => ({ ...r }));
  const group = { id: "g1", name: "Zirtue", repos: ["p2", "p1", "p3"], home_repo_id: "p1", defaults: {}, created_at: "" };

  it("is the group's repos, home first, for a chat in the home repo", () => {
    setCachedRepoGroups([group]);
    const spec = groupGitSpecFor({ project_id: "p1" }, projects);
    expect(spec.name).toBe("Zirtue");
    expect(spec.repos.map((r) => r.name)).toEqual(["zng-app", "zng-api", "zng-admin"]);
  });

  it("is null for a chat in a member repo that is not the home, and for a project in no group", () => {
    setCachedRepoGroups([group]);
    expect(groupGitSpecFor({ project_id: "p2" }, projects)).toBeNull();
    expect(groupGitSpecFor({ project_id: "other" }, projects)).toBeNull();
  });

  it("is null once only one repo of the group is left", () => {
    setCachedRepoGroups([{ ...group, repos: ["p1"] }]);
    expect(groupGitSpecFor({ project_id: "p1" }, projects)).toBeNull();
  });
});
