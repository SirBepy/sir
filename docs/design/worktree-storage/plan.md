# Worktree storage: plan

Goal (Joe): sub worktrees eat too much disk. Reuse and share files, delete idle ones. Joe approved this plan ("Good, build it", 2026-12-23).

## Facts (measured before this plan)

- Real disk use is **78.5 GB across 174 conductor sub folders** (hardlinks counted once), not the logged 181 GB.
- About **85 percent** of a sub's own build is rustc incremental cache (6.2 GB of 7.4 GB in the biggest one today). Third-party crates are already shared once (3.4 GB base); node_modules are hardlinks.
- Trees outlive their subs because `worktree/orphans.rs` refuses any repo with a submodule (about **32 GB** stuck).
- Worst case after all rounds: about **9.5 GB**.

## Rounds

| Round | What | Notes |
|---|---|---|
| R0 | Measure incremental on vs off, save this plan | Done, see "R0 results" |
| R1 | Orphan sweep accepts a clean submodule at its recorded commit | Frees about 32 GB |
| R2 | Bootstrap hardlinks `e2e/drivers` instead of `Copy-Item` | `write_build_config` does **not** set `incremental=false` (R0 verdict: no) |
| R3 | Merged trees idle 12 h are removed even with the main chat open; continue rebuilds a tree at the same path; build sweep covers rowless holders | |
| R4 | nlink-aware real-bytes budget per repo; cap of 4 live trees per project (settable, `#[serde(default)]`); a "Clean up now" button | A cap, not a pool: reuse of folders was dropped (D3535) |
| R5 | Make the tree at launch, not at spawn, so queued subs hold no tree | Built for a sub with an `after` hold (`tree_at_launch` in its brief); a sub that starts at once and a carried-on sub keep the spawn-time tree. See docs/architecture/subchats.md |
| R6 | On idle or finish, delete only `target/debug/incremental` (keep the rest), off thread | Replaces the "incremental off" idea; gets the same disk win without slowing live rebuilds. Built: `build_target::free_incremental` takes cargo's own `debug/.cargo-lock` (a running build means skip, a starting one waits), called at a blocked finish (`land.rs`, a landed finish already frees the whole folder) and by the hourly `sweep_targets` for idle subs quiet 10 minutes; `Settings.sub_incremental_cleanup`, default on. The post-delete rebuild time is still not measured |
| R7 | Measure first: `compact /c /exe:lzx` on cold trees, own files only (skip nlink>1); keep only if the ratio pays | |

## R0 results

Method: scratch copy of the repo under `.for_bepy/r0` (src-tauri, crates, vendor, src, assets, tests, browser-extension, sidecars, stub `dist/`), two copies of the existing sub target (`target/debug`, 3.7 GB, third-party deps already built). `cargo build --manifest-path src-tauri/Cargo.toml` (dev profile, the big own crate `claude-conductor` lib), cargo alone, nothing else building. Base build, then three edits (append one `pub const` line to `src/lib.rs`, rebuild). ON = default incremental; OFF = `CARGO_INCREMENTAL=0`.

| | Base build | Edit 1 | Edit 2 | Edit 3 | Edit avg | `debug/incremental` | `debug` total |
|---|---|---|---|---|---|---|---|
| Incremental ON | 548 s | 90 s | 116 s | 93 s | **about 100 s** | 2651 MB | 7507 MB |
| Incremental OFF | 561 s | 251 s | 285 s | 312 s | **about 283 s** | 0 MB | 4924 MB |

- Edit-and-rebuild is **about 2.8x slower** with incremental off (+183 percent), far over the 25 percent line.
- Disk: off saves about 2.6 GB of 7.5 GB (34 percent) in `debug`; the rest is the copied deps and non-incremental output. (The ON incremental dir is 2.6 GB here vs 6.2 GB in the real biggest sub: that sub has had many more edits and builds.)
- Base builds are equal (548 vs 561 s), so the machine load was comparable between runs.

### R2 verdict: NO

Turning incremental off for sub worktrees is **not acceptable**: the rebuild gets slower by far more than 25 percent. R2 keeps only the `e2e/drivers` hardlink change; `write_build_config` stays as is. The disk win from the incremental cache comes from R6 instead (delete `target/debug/incremental` once a sub is idle or finished, so live subs keep fast rebuilds).

Caveats (reviewer findings, not measured here):
- R6 only avoids the slowdown if cleared trees are rarely rebuilt: the first rebuild after the delete has no cache, so expect roughly the OFF cost (about 250-310 s) once, then fast again. That post-delete rebuild was not timed; measure it when building R6.
- Single run per configuration, three edits each, ON run before OFF; the OFF edits trend upward (251, 285, 312). The fastest OFF edit is still 2.5x the slowest ON edit, so the verdict holds.
- The 85 percent incremental share is from the real sub (6.2/7.4 GB). This benchmark reproduces a smaller share (2651 of 7507 MB, about 70 percent of the own build once the copied 3.7 GB of deps is excluded), because the scratch tree had only a few edits.
- The 9.5 GB worst case is the earlier estimate from the approved plan; its derivation (4-tree cap, 3.4 GB shared base, per-tree size after R6) is not redone in R0.
