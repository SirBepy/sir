//! The platform's "do not idle-sleep" call. Cannot be exercised by a test: the effect is the machine
//! staying awake, which only a real device shows.

use super::SleepBlock;

pub fn new_block() -> Box<dyn SleepBlock> {
    Box::new(Block::default())
}

/// `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` holds only for the calling thread's
/// lifetime and is cleared by that same thread, so a dedicated thread owns it and parks on a channel
/// until release. If the daemon dies the thread dies with it and the block ends, never outliving us.
#[cfg(windows)]
#[derive(Default)]
struct Block {
    stop: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl SleepBlock for Block {
    fn acquire(&mut self) {
        use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
        if self.is_dead() {
            self.release();
        }
        if self.stop.is_some() {
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let spawned = std::thread::Builder::new().name("keep-awake".into()).spawn(move || {
            // SAFETY: plain Win32 call with flag constants and no pointers.
            let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            if prev.0 == 0 {
                log::warn!("keep_awake: SetThreadExecutionState refused the request");
            }
            // A closed channel (release or a dropped sender) ends the wait the same as a message.
            let _ = rx.recv();
            // SAFETY: as above; ES_CONTINUOUS alone clears the requirement set by this thread.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        });
        match spawned {
            Ok(handle) => {
                self.stop = Some(tx);
                self.thread = Some(handle);
            }
            Err(e) => log::warn!("keep_awake: could not start the holder thread: {e}"),
        }
    }

    fn release(&mut self) {
        self.stop = None;
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }

    fn is_dead(&mut self) -> bool {
        // The thread only returns after release closes its channel, so a finished one under a held sender
        // means it died (a panic in the Win32 call path).
        self.thread.as_ref().is_some_and(|h| h.is_finished())
    }
}

/// `caffeinate -i` creates the same IOPMAssertion (PreventUserIdleSystemSleep) a direct IOKit call would,
/// without linking IOKit or CoreFoundation. `-w <pid>` makes it exit when this daemon does, so a crash
/// cannot leave the Mac awake.
#[cfg(target_os = "macos")]
#[derive(Default)]
struct Block {
    child: Option<std::process::Child>,
}

#[cfg(target_os = "macos")]
impl SleepBlock for Block {
    fn acquire(&mut self) {
        // A caffeinate that exited on its own holds nothing: reap it and start a new one.
        if let Some(child) = self.child.as_mut() {
            if !matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            self.child = None;
        }
        match std::process::Command::new("caffeinate").args(["-i", "-w", &std::process::id().to_string()]).spawn() {
            Ok(child) => self.child = Some(child),
            Err(e) => log::warn!("keep_awake: could not start caffeinate: {e}"),
        }
    }

    fn release(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn is_dead(&mut self) -> bool {
        self.child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(Some(_))))
    }
}

/// Linux and the rest: no block is taken (the app ships for Windows and macOS only).
#[cfg(not(any(windows, target_os = "macos")))]
#[derive(Default)]
struct Block;

#[cfg(not(any(windows, target_os = "macos")))]
impl SleepBlock for Block {
    fn acquire(&mut self) {}
    fn release(&mut self) {}
    fn is_dead(&mut self) -> bool {
        false
    }
}
