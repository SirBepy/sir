//! Process-tree kill. A pid alone proves nothing: the OS reuses a pid once its process ends, and a Toolhelp snapshot
//! reports a process's parent pid without ever checking that the parent is still the process that started it. A
//! child whose parent exited keeps the old parent pid, so when that pid is handed to an unrelated process (the app
//! itself included) the unrelated process looks like a descendant of the dead root. Every victim therefore has to be
//! provably younger than the process it hangs from, and the caller's own pid and ancestors are never touched.
//! A caller that recorded the root's creation time when it started it can still clear the root's survivors after the
//! root has exited: a process created after that time and naming the root's pid is provably a descendant of it.

/// One live process as a snapshot sees it.
#[cfg(any(windows, test))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProcInfo {
    pub pid: u32,
    pub ppid: u32,
    /// Creation time in 100 ns ticks (Windows FILETIME); None when the process could not be opened for it.
    pub created: Option<u64>,
    pub exe: String,
}

/// What `plan_kill` decided: the processes to end in kill order, or why nothing may be ended.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct KillPlan {
    pub victims: Vec<ProcInfo>,
    pub refused: Option<&'static str>,
    /// Processes that name a victim as parent but whose creation time could not be read, so neither they nor anything
    /// below them was proven a descendant. Reported so a leftover is traceable.
    pub skipped: Vec<ProcInfo>,
}

/// Pure planning step, so the pid-reuse and ancestor cases are testable without killing anything.
/// `own` is the pid of the process that is asking: it and its ancestors are protected. `root_created` is the root's
/// creation time recorded when it was started, if the caller has one: it lets the tree of an already exited root be
/// cleared, and refuses a root pid that now belongs to a different process.
#[cfg(any(windows, test))]
pub(crate) fn plan_kill(procs: &[ProcInfo], root: u32, own: u32, root_created: Option<u64>) -> KillPlan {
    let refuse = |why: &'static str| KillPlan { victims: Vec::new(), refused: Some(why), skipped: Vec::new() };
    // Pid 0 and 4 are the idle and system processes; a stored pid of 0 is an unset field, never a target.
    if root == 0 || root == 4 {
        return refuse("root is a system pid");
    }
    let by_pid = |pid: u32| procs.iter().find(|p| p.pid == pid);

    // Own pid plus every ancestor. A hop is followed unless the parent is provably younger than the child (a
    // reused parent pid); an unreadable time keeps the hop, because over-protecting is the safe error here.
    let mut protected: Vec<u32> = vec![own];
    let mut cur = own;
    while let Some(p) = by_pid(cur) {
        let parent = p.ppid;
        if parent == 0 || protected.contains(&parent) {
            break;
        }
        match by_pid(parent) {
            Some(pp) if !matches!((pp.created, p.created), (Some(a), Some(b)) if a > b) => {
                protected.push(parent);
                cur = parent;
            }
            _ => break,
        }
    }
    if protected.contains(&root) {
        return refuse("root is this process or one of its ancestors");
    }

    // A root that already exited is stood in for by a record of its recorded creation time; without one, whatever
    // still names it as parent only matches by pid, which proves nothing.
    let (root_info, root_gone) = match (by_pid(root), root_created) {
        (Some(live), Some(recorded)) if live.created.is_some_and(|c| c != recorded) => {
            return refuse("root pid now belongs to a process started after the recorded one");
        }
        (Some(live), _) => (live.clone(), false),
        (None, Some(recorded)) => (ProcInfo { pid: root, ppid: 0, created: Some(recorded), exe: "(exited root)".into() }, true),
        (None, None) => return refuse("root is not running"),
    };
    if root_info.created.is_none() {
        return refuse("root creation time unreadable, so its descendants cannot be proven");
    }

    let mut victims: Vec<ProcInfo> = vec![root_info];
    let mut skipped: Vec<ProcInfo> = Vec::new();
    let mut i = 0;
    while i < victims.len() {
        let parent = victims[i].clone();
        i += 1;
        for c in procs {
            if c.ppid != parent.pid || c.pid == parent.pid || victims.iter().any(|v| v.pid == c.pid) {
                continue;
            }
            if protected.contains(&c.pid) || c.pid == 0 || c.pid == 4 {
                continue;
            }
            // Created before the parent it names: that is a reused parent pid, not a descendant.
            match (c.created, parent.created) {
                (Some(cc), Some(pc)) if cc >= pc => victims.push(c.clone()),
                (None, _) | (_, None) => skipped.push(c.clone()),
                _ => {}
            }
        }
    }
    if root_gone {
        victims.remove(0);
    }
    KillPlan { victims, refused: None, skipped }
}

#[cfg(windows)]
mod win {
    use super::ProcInfo;
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    fn filetime_u64(ft: FILETIME) -> u64 {
        ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64
    }

    /// Creation time of an open process handle.
    unsafe fn created_of(h: HANDLE) -> Option<u64> {
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u).ok()?;
        Some(filetime_u64(c))
    }

    /// Every live process with its parent pid, creation time and exe name; None when no snapshot can be taken.
    pub(super) fn snapshot() -> Option<Vec<ProcInfo>> {
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
            let mut out = Vec::new();
            let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    let created = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID).ok().and_then(|h| {
                        let t = created_of(h);
                        let _ = CloseHandle(h);
                        t
                    });
                    out.push(ProcInfo {
                        pid: entry.th32ProcessID,
                        ppid: entry.th32ParentProcessID,
                        created,
                        exe: String::from_utf16_lossy(&entry.szExeFile[..len]),
                    });
                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
            Some(out)
        }
    }

    /// Creation time of the live process `pid`, for recording when a child is started.
    pub(super) fn created_of_pid(pid: u32) -> Option<u64> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let t = created_of(h);
            let _ = CloseHandle(h);
            t
        }
    }

    /// Ends `victim` only if the process now holding its pid still has the creation time the plan saw; the pid can be
    /// reused between the snapshot and this call. True when the process was ended.
    pub(super) fn terminate_if_same(victim: &ProcInfo) -> bool {
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, victim.pid) else {
                return false;
            };
            let same = created_of(h) == victim.created;
            let ended = same && TerminateProcess(h, 1).is_ok();
            let _ = CloseHandle(h);
            ended
        }
    }
}

/// Creation time of the live process `pid` in the unit `kill_tree_since` takes; None when unreadable, and always
/// None off Windows, where the kill is a process-group kill that needs no proof of descent.
pub fn process_created(pid: u32) -> Option<u64> {
    #[cfg(windows)]
    {
        win::created_of_pid(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        None
    }
}

/// `own` is a parameter so a test can name a throwaway process as the protected one.
#[cfg(windows)]
pub(crate) fn kill_tree_as(pid: u32, own: u32, root_created: Option<u64>) {
    let Some(procs) = win::snapshot() else {
        // A direct kill by bare pid is what this function exists to avoid, so no snapshot means no kill.
        log::warn!("kill_tree: root {pid} not killed, no process snapshot");
        return;
    };
    let plan = plan_kill(&procs, pid, own, root_created);
    if let Some(why) = plan.refused {
        log::warn!("kill_tree: root {pid} not killed: {why}");
        return;
    }
    for s in &plan.skipped {
        log::warn!("kill_tree: root {pid}: {} pid {} (parent {}) not killed, its creation time or its parent's is unreadable", s.exe, s.pid, s.ppid);
    }
    let root_exe = plan.victims.first().map(|v| v.exe.as_str()).unwrap_or("?");
    log::info!("kill_tree: root {pid} ({root_exe}), {} process(es) in the tree", plan.victims.len());
    for v in &plan.victims {
        let ended = win::terminate_if_same(v);
        log::info!("kill_tree: root {pid}: {} pid {} (parent {}) {}", v.exe, v.pid, v.ppid, if ended { "killed" } else { "not killed (gone or pid reused)" });
    }
}

#[cfg(windows)]
pub fn kill_tree(pid: u32) {
    kill_tree_as(pid, std::process::id(), None);
}

/// [`kill_tree`] for a root whose creation time was recorded when it started (see [`process_created`]), so a root
/// that has already exited still has its surviving children ended.
#[cfg(windows)]
pub fn kill_tree_since(pid: u32, root_created: Option<u64>) {
    kill_tree_as(pid, std::process::id(), root_created);
}

#[cfg(not(windows))]
pub fn kill_tree_since(pid: u32, _root_created: Option<u64>) {
    kill_tree(pid);
}

/// Pure guard for a unix kill: refuses our own pid, our parent and our own process group.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn unix_kill_allowed(pid: u32, own_pid: u32, own_ppid: u32, own_pgrp: u32, target_pgrp: Option<u32>) -> Result<(), &'static str> {
    if pid <= 1 {
        return Err("root is a system pid");
    }
    if pid == own_pid || pid == own_ppid {
        return Err("root is this process or its parent");
    }
    match target_pgrp {
        None => Err("root is not running"),
        Some(g) if g == own_pgrp => Err("root shares this process's group"),
        Some(_) => Ok(()),
    }
}

#[cfg(target_os = "macos")]
pub fn kill_tree(pid: u32) {
    // The spawned claude was setsid'd, so its PGID equals its PID. killpg reaps every descendant (node subprocesses
    // etc.) in one call; a group cannot be filtered by start time, so the guard is on the group itself.
    unsafe {
        let own_pid = libc::getpid() as u32;
        let own_ppid = libc::getppid() as u32;
        let own_pgrp = libc::getpgrp() as u32;
        let pgid = libc::getpgid(pid as libc::pid_t);
        let target_pgrp = if pgid < 0 { None } else { Some(pgid as u32) };
        if let Err(why) = unix_kill_allowed(pid, own_pid, own_ppid, own_pgrp, target_pgrp) {
            log::warn!("kill_tree: root {pid} not killed: {why}");
            return;
        }
        let exe = crate::util::process::pid_process_name(pid).unwrap_or_else(|| "?".into());
        if target_pgrp == Some(pid) {
            log::info!("kill_tree: root {pid} ({exe}), killing its process group");
            libc::killpg(pid as libc::pid_t, libc::SIGKILL);
        } else {
            // Not a group leader (a user's own terminal claude): only that one process.
            log::info!("kill_tree: root {pid} ({exe}), not a group leader, killing the process only");
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn kill_tree(_pid: u32) {}

/// Ends a tokio child and everything it started, then reaps it. `Child::kill` alone ends only the top process: a shim
/// launch (cmd, then node), a python server or any grandchild would keep running (and keep billing or holding files)
/// until the daemon exits. On Windows the tree is found by parent pid; on macOS the child must have been started in its
/// own process group (`process_group(0)`); elsewhere `kill_tree` does nothing and only the top process ends.
pub async fn kill_child_tree(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        kill_tree(pid);
    }
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, created: u64) -> ProcInfo {
        ProcInfo { pid, ppid, created: Some(created), exe: format!("p{pid}.exe") }
    }
    fn pids(plan: &KillPlan) -> Vec<u32> {
        plan.victims.iter().map(|v| v.pid).collect()
    }

    #[test]
    fn a_real_tree_is_killed_root_first() {
        let procs = [p(10, 1, 100), p(11, 10, 110), p(12, 11, 120), p(99, 1, 50)];
        let plan = plan_kill(&procs, 10, 99, None);
        assert_eq!(plan.refused, None);
        assert_eq!(pids(&plan), vec![10, 11, 12]);
    }

    #[test]
    fn a_process_older_than_the_root_that_names_its_pid_is_not_a_descendant() {
        // The app (pid 50, started at 10) once had a parent that died; pid 700 was later reused by the stored root.
        let procs = [p(700, 1, 500), p(701, 700, 510), p(50, 700, 10)];
        let plan = plan_kill(&procs, 700, 999, None);
        assert_eq!(pids(&plan), vec![700, 701], "pid 50 predates the root, so only the pid matches");
    }

    #[test]
    fn a_reused_pid_below_a_real_child_is_not_followed() {
        let procs = [p(10, 1, 100), p(11, 10, 110), p(60, 11, 20)];
        assert_eq!(pids(&plan_kill(&procs, 10, 999, None)), vec![10, 11]);
    }

    #[test]
    fn own_pid_is_refused_as_root() {
        let procs = [p(10, 1, 100), p(11, 10, 110)];
        let plan = plan_kill(&procs, 11, 11, None);
        assert!(plan.victims.is_empty() && plan.refused.is_some());
    }

    #[test]
    fn an_ancestor_of_the_caller_is_refused_as_root() {
        let procs = [p(10, 1, 100), p(11, 10, 110), p(12, 11, 120)];
        for ancestor in [10, 11] {
            let plan = plan_kill(&procs, ancestor, 12, None);
            assert!(plan.victims.is_empty() && plan.refused.is_some(), "ancestor {ancestor} must be refused");
        }
    }

    #[test]
    fn the_caller_is_never_a_victim_below_a_root_that_is_not_its_ancestor() {
        // A stale root whose pid the caller's lineage reuses: caller 12 hangs from a parent pid 10 it outlived.
        let procs = [p(10, 1, 300), p(11, 10, 310), p(12, 10, 310)];
        let plan = plan_kill(&procs, 11, 12, None);
        assert_eq!(pids(&plan), vec![11]);
        let plan = plan_kill(&procs, 10, 12, None);
        assert!(plan.victims.is_empty(), "10 is the caller's parent");
    }

    #[test]
    fn a_reused_parent_pid_does_not_make_the_root_an_ancestor() {
        // Caller 12 (created 100) names parent 10, but pid 10 now belongs to a process created at 500: reused.
        let procs = [p(10, 1, 500), p(11, 10, 510), p(12, 10, 100)];
        let plan = plan_kill(&procs, 10, 12, None);
        assert_eq!(pids(&plan), vec![10, 11], "10 is a stranger, 12 is not its child and is left alone");
    }

    #[test]
    fn a_missing_root_kills_nothing() {
        let procs = [p(11, 10, 110)];
        let plan = plan_kill(&procs, 10, 999, None);
        assert!(plan.victims.is_empty() && plan.refused.is_some());
    }

    #[test]
    fn a_root_with_an_unreadable_time_kills_nothing() {
        let mut root = p(10, 1, 100);
        root.created = None;
        let plan = plan_kill(&[root, p(11, 10, 110)], 10, 999, None);
        assert!(plan.victims.is_empty() && plan.refused.is_some());
    }

    #[test]
    fn a_child_with_an_unreadable_time_is_left_alone() {
        let mut c = p(11, 10, 0);
        c.created = None;
        let plan = plan_kill(&[p(10, 1, 100), c], 10, 999, None);
        assert_eq!(pids(&plan), vec![10]);
        assert_eq!(plan.skipped.iter().map(|s| s.pid).collect::<Vec<_>>(), vec![11], "a skipped child is reported, not silent");
    }

    #[test]
    fn an_exited_root_with_a_recorded_time_still_has_its_later_children_ended() {
        // Root 10 started at 100 and is gone. 11 and its child 13 started after it; 12 names pid 10 but is older.
        let procs = [p(11, 10, 110), p(12, 10, 50), p(13, 11, 120), p(99, 1, 10)];
        let plan = plan_kill(&procs, 10, 99, Some(100));
        assert_eq!(plan.refused, None);
        assert_eq!(pids(&plan), vec![11, 13], "the exited root itself is not a victim, the older process is spared");
    }

    #[test]
    fn an_exited_root_never_reaches_the_caller_or_its_ancestors() {
        // The caller (12) is a child of 11, which names the dead root: both are protected.
        let procs = [p(11, 10, 110), p(12, 11, 120), p(13, 10, 130)];
        let plan = plan_kill(&procs, 10, 12, Some(100));
        assert_eq!(pids(&plan), vec![13]);
    }

    #[test]
    fn a_root_pid_now_held_by_another_process_is_refused_even_with_a_recorded_time() {
        let procs = [p(10, 1, 500), p(11, 10, 510)];
        let plan = plan_kill(&procs, 10, 999, Some(100));
        assert!(plan.victims.is_empty() && plan.refused.is_some());
    }

    #[test]
    fn a_live_root_with_the_recorded_time_is_killed_with_its_tree_as_before() {
        let procs = [p(10, 1, 100), p(11, 10, 110)];
        assert_eq!(pids(&plan_kill(&procs, 10, 999, Some(100))), vec![10, 11]);
    }

    #[test]
    fn system_pids_are_never_roots() {
        let procs = [p(0, 0, 1), p(4, 0, 1)];
        assert!(plan_kill(&procs, 0, 999, None).refused.is_some());
        assert!(plan_kill(&procs, 4, 999, None).refused.is_some());
    }

    #[test]
    fn the_unix_guard_refuses_self_parent_own_group_and_the_gone() {
        assert!(unix_kill_allowed(500, 100, 50, 100, Some(500)).is_ok());
        assert!(unix_kill_allowed(1, 100, 50, 100, Some(1)).is_err());
        assert!(unix_kill_allowed(100, 100, 50, 100, Some(100)).is_err());
        assert!(unix_kill_allowed(50, 100, 50, 100, Some(50)).is_err());
        assert!(unix_kill_allowed(500, 100, 50, 100, Some(100)).is_err());
        assert!(unix_kill_allowed(500, 100, 50, 100, None).is_err());
    }

    #[cfg(windows)]
    fn alive(pid: u32) -> bool {
        // Asks the process itself, never a Toolhelp snapshot: a snapshot can fail while the parallel lib run
        // churns processes, and a failed one read as "gone" made `alive(kid)` flake before the kill.
        use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
            let mut code = 0u32;
            let ok = GetExitCodeProcess(h, &mut code).is_ok();
            let _ = CloseHandle(h);
            ok && code == STILL_ACTIVE.0 as u32
        }
    }

    /// A throwaway `cmd` that starts `ping` for about 30 seconds: a parent with one child.
    #[cfg(windows)]
    fn spawn_pair() -> std::process::Child {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "ping -n 30 127.0.0.1 >NUL"])
            .creation_flags(0x0800_0000)
            .spawn()
            .expect("spawn throwaway cmd")
    }

    #[cfg(windows)]
    fn child_of(pid: u32) -> u32 {
        for _ in 0..50 {
            if let Some(c) = win::snapshot().and_then(|s| s.into_iter().find(|p| p.ppid == pid)) {
                return c.pid;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        panic!("throwaway cmd never started its child");
    }

    #[cfg(windows)]
    #[test]
    fn kill_tree_ends_a_real_throwaway_tree() {
        let mut root = spawn_pair();
        let kid = child_of(root.id());
        kill_tree(root.id());
        let _ = root.wait();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!alive(kid), "the grandchild must be gone with its root");
    }

    #[cfg(windows)]
    #[test]
    fn kill_tree_on_the_own_pid_leaves_the_caller_alive() {
        kill_tree(std::process::id());
        assert!(alive(std::process::id()));
    }

    #[cfg(windows)]
    #[test]
    fn kill_tree_on_an_ancestor_of_the_caller_leaves_it_alive() {
        // The throwaway `ping` plays the caller, so its parent `cmd` is an ancestor of the caller.
        let mut root = spawn_pair();
        let kid = child_of(root.id());
        kill_tree_as(root.id(), kid, None);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let survived = alive(root.id()) && alive(kid);
        kill_tree(root.id());
        let _ = root.wait();
        assert!(survived, "an ancestor of the caller and the caller must both survive");
    }

    #[cfg(windows)]
    #[test]
    fn a_recorded_root_time_ends_the_children_of_a_root_that_already_exited() {
        let mut root = spawn_pair();
        // The `ping`, not the console host that may sit beside it: only `ping` outlives its parent.
        let kid = (0..50)
            .find_map(|_| {
                std::thread::sleep(std::time::Duration::from_millis(100));
                win::snapshot().and_then(|s| s.into_iter().find(|p| p.ppid == root.id() && p.exe.eq_ignore_ascii_case("ping.exe")))
            })
            .expect("the throwaway cmd never started ping")
            .pid;
        let created = process_created(root.id());
        assert!(created.is_some());
        // Only the top process dies; its `ping` child lives on, still naming the dead root as parent.
        root.kill().unwrap();
        let _ = root.wait();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(alive(kid));
        kill_tree_since(root.id(), created);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!alive(kid), "the orphan must be ended once the root's creation time is recorded");
    }

    #[cfg(windows)]
    #[test]
    fn kill_tree_on_a_dead_root_pid_kills_nothing() {
        let mut gone = spawn_pair();
        let dead = gone.id();
        kill_tree(dead);
        let _ = gone.wait();
        let mut other = spawn_pair();
        let other_kid = child_of(other.id());
        kill_tree(dead);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let survived = alive(other_kid);
        kill_tree(other.id());
        let _ = other.wait();
        assert!(survived, "a stale pid must not reach an unrelated process");
    }
}
