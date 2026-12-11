use super::*;

/// Whether the machines registry still pairs a machine an entry waits for.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Pairing {
    Paired,
    /// The registry file was read cleanly and holds no such peer: nothing will ever carry its entries.
    Absent,
    /// The registry file could not be read (locked, damaged): it says nothing about the machine.
    Unknown,
}

/// The pairing of `machine_id`. The in-memory registry answers `Paired`; for a machine it does not
/// hold, the registry file has to say so too, because the registry falls back to an empty list when its
/// file cannot be read, and an unreadable file must not read as "everything was unpaired".
pub fn pairing_of(registry: &crate::daemon::machines::MachineRegistry, machine_id: &str) -> Pairing {
    if registry.peer(machine_id).is_some() {
        return Pairing::Paired;
    }
    // A registry that lost its list to a damaged file rewrites it clean, and without this the
    // rewritten file would "prove" every earlier pairing gone.
    if !registry.loaded_clean() {
        return Pairing::Unknown;
    }
    match registry.file_lists_peer(machine_id) {
        // Listed in the file but not held in memory: the two disagree, which proves nothing.
        Some(true) | None => Pairing::Unknown,
        Some(false) => Pairing::Absent,
    }
}

/// Drops what waits for a machine that is no longer paired: all of it when the registry says so
/// ([`Pairing::Absent`]), only entries older than [`MAX_UNVERIFIED_AGE_DAYS`] when it could not say
/// ([`Pairing::Unknown`]), nothing for a paired machine. The event numbers stay, so a number is
/// still never reused. Returns how many entries went.
pub(super) fn prune_unpaired_at(path: &Path, machine_id: &str, pairing: Pairing, now: chrono::DateTime<chrono::Utc>) -> std::io::Result<usize> {
    if pairing == Pairing::Paired {
        return Ok(0);
    }
    let mut c = try_read_at(path)?;
    let before = c.entries.len();
    let too_old = |e: &Entry| {
        chrono::DateTime::parse_from_rfc3339(&e.created_at).is_ok_and(|t| now.signed_duration_since(t) > chrono::Duration::days(MAX_UNVERIFIED_AGE_DAYS))
    };
    c.entries.retain(|e| e.machine_id != machine_id || (pairing == Pairing::Unknown && !too_old(e)));
    let dropped = before - c.entries.len();
    if dropped > 0 {
        write_at(path, &c)?;
        log::warn!("subchats: dropped {dropped} queued call(s) for {machine_id}, which is not paired any more ({pairing:?})");
    }
    Ok(dropped)
}
