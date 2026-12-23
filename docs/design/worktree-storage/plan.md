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
| R7 | Measure first: `compact /c /exe:lzx` on cold trees, own files only (skip nlink>1); keep only if the ratio pays | Measured, see "R7 results": the ratio pays (about 77 percent saved, no slower rebuild). Compressing "trees idle over 24 h" had nothing to act on (the 3-hour sweep deletes them first), so Joe picked the other way (2026-12-23): **keep an idle sub's build folder compressed for a week instead of deleting it after 3 hours**. Built: `Settings.sub_compress_idle_builds` (default off, Windows only), `build_target::compress_cold` / `compress_target`, called by `sweep_targets` |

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

## R7 results

Method: a copy of a finished sub's `target/debug` (its own build plus third-party deps), cargo alone, `compact /c /s /i /exe:lzx` run with the process at Idle priority, one folder at a time; builds at BelowNormal with `CARGO_BUILD_JOBS=4`. A scratch repo copy under `.for_bepy/r7` (same recipe as R0), a base build (242 s), 3 edits, compress, 3 more edits.

| | Result |
|---|---|
| Ratio, a 4.0 GB copy (deps, fingerprints, build output, no incremental) | 3.98 GB -> 1.10 GB, **3.6 to 1, 72 percent saved** |
| Ratio, the same folder after the build and 3 edits (7.47 GB; `debug/incremental` left uncompressed) | 7.47 GB -> about 1.7 GB, **about 4.4 to 1, 77 percent saved** (compact reports 10.83 GB -> 5.04 GB for the whole folder, of which the 3.4 GB incremental cache is stored as is) |
| Time to compress | 407 s for 4.0 GB, 819 s for 7.5 GB, at Idle priority (about 10 to 11 s per 100 MB) |
| CPU | `compact.exe` itself used 13 s for the 4 GB run; the LZX work is done by the kernel and was not counted there (UNVERIFIED how much total CPU it took) |
| Edit-and-rebuild, uncompressed (3 edits) | 125 s, 170 s, 115 s (about 137 s avg) |
| Edit-and-rebuild, same folder compressed (3 more edits) | 79 s, 52 s, 58 s (about 63 s avg) |

- Both gates pass: far over the 30 percent line, and the rebuild is **not slower**. It was faster, but the uncompressed edits ran while other builds loaded the machine, so read it as "no measurable slowdown", not as a speedup (single run each). Files cargo writes later are stored uncompressed.
- Hardlinks: `compact` on a hardlinked file compresses the one shared file for every link, so any step must still skip nlink > 1 files (the shared base, `node_modules` links), as briefed.

### R7 verdict: the planned step has no target; built the keep-compressed variant instead

What was asked first (compact trees idle over 24 h) was dropped for the reason below. Joe chose option 1 of the two listed under it; "What was built" follows that list.

The ratio is worth having, but the step has no target under today's rules:

- `build_target::sweep_idle` (hourly, `worktree::sweep::sweep_targets`) deletes the **whole** build folder of every sub the registry calls idle once it sat unwritten 3 h (`TARGET_IDLE`), after promoting its deps to the shared base. R6's incremental delete only covers the gap before that.
- So a tree idle over 24 h has no own `target/` left. What survives is a sub that is not idle (running, held, queued: never compacted) and the shared build base (3.4 GB, every file nlink > 1, so excluded by the nlink rule).
- A "compact trees idle over 24 h" step would run on an empty set: dead code.

Two ways the numbers could pay later, each a policy change nobody asked for yet:
1. Keep an idle sub's build folder compressed (about 1.7 GB per 7.5 GB) instead of deleting it after 3 h, so a continue skips the full rebuild (548 s base build in R0). Costs about 1.7 GB per kept tree and about 14 minutes of idle-priority work per tree.
2. Compact the shared build base once (3.4 GB -> about 0.8 GB, saving about 2.6 GB). It is hardlinked into live subs, so this first needs a check that cargo never rewrites a seeded dep in place. Not built.

### What was built (option 1)

- `Settings.sub_compress_idle_builds`, `#[serde(default)]`, **off by default**, machine-local (`settings/sync.rs`). A settings.json from before the field loads with it off (test). No UI toggle yet, as with R6's setting.
- On Windows with the setting on, `worktree::sweep::sweep_targets` passes `COMPRESSED_KEEP` (7 days) instead of `TARGET_IDLE` (3 h) to `build_target::sweep_idle`, so an idle finished sub's build folder stays a week and is then freed as before (promote deps to the base, delete). Off, or on another platform, nothing changes.
- After the hourly build sweep, `worktree::sweep::compress_idle_builds` calls `build_target::compress_cold`, which compresses ONE idle holder per repo per sweep (idle by `holder_is_idle`, unwritten for 3 h): `compact.exe /c /i /q /exe:lzx` on batches of at most 12,000 command-line characters and 256 MB (seconds of work), at Idle CPU priority, no window. It runs on the hourly sweep thread only: "Clean up now" never compresses (a pass takes minutes), though with the setting on it also no longer frees idle folders after 3 h, only after a week. Before every batch the sub is asked again whether it is idle: a sub continued meanwhile ends the pass, so its cargo waits at most for the batch already running.
- Only a folder's **own** files in `target/debug` (the one profile whose cargo lock is taken): size at least 4 KiB, link count 1 (the shared base's hardlinks and `node_modules` links are untouched), never under `debug/incremental`, links never followed. So a seeded sub compresses only its private part (about 2 GB nominal), not the base's deps.
- Safe next to cargo: each batch runs under `debug/.cargo-lock` taken with `try_lock`; a running cargo ends the pass as Busy, files already done stay compressed. A folder with no cargo lock is skipped.
- `holder/.cc-compressed` (outside `target`, so it never moves the folder's quiet time) holds the last finished pass's START as its mtime; the next pass takes only files written after it, so a file cargo wrote during the pass is met next time. `build_target::free` removes it with the folder.
- Tests: a recorder stands in for `compact.exe` for selection, batching, lock and one-per-call rules; one Windows test runs the real `compact.exe` on a path with a space and checks the file reads back whole, takes less than half the space on disk, and its folder's mtime is unchanged. Each new test was proven red against a mutation of the code it covers.
- Known limits (reviewer findings): a file `compact` skipped (held open) is older than the mark and stays uncompressed; a `compact.exe` that hangs has no timeout and holds the lock (the byte cap only bounds a healthy batch); final artifacts uplifted by cargo have link count 2 and are skipped, so part of the big files may not shrink; a landed finish (`land.rs` `free`) that fires during a pass can fail to delete the folder while `compact.exe` holds a file (the next sweep retries); the disk budget (`worktree::budget::measure`, the cap sweep, `dir_size`) adds up **logical** sizes, so compressed folders still count at full size and the cap pressure does not drop.
- Not measured on a real finished sub in the daemon: how many bytes this really keeps per tree, and the continue-after-keep rebuild time (the scratch rebuild above is the only timing). UNVERIFIED live.
