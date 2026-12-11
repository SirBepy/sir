use super::*;

/// How long the stored values are reused before the store is read again. A card clears them at once;
/// this bounds how long a token added by hand (the Settings page, an edited `.env`) goes unmasked.
pub(super) const STORED_TTL: Duration = Duration::from_secs(120);

impl Engine {
    /// Every other secret in the store, read at most once per [`STORED_TTL`]. A response can quote a
    /// token of another service (Joe's Linear key pasted into a Shortcut story), and the masker built
    /// from the called service alone would hand it to the chat as it is. A name that is not stored is
    /// skipped; a read that fails is skipped too, but then nothing is cached, so the next call reads
    /// again instead of trusting an empty answer for [`STORED_TTL`]. The call's own secrets are read,
    /// and checked, apart.
    pub(super) fn stored_secret_values(&self) -> Arc<Vec<String>> {
        if let Some((at, values)) = &*self.stored.lock().unwrap() {
            if at.elapsed() < STORED_TTL {
                return values.clone();
            }
        }
        let generation = self.stored_gen.load(Ordering::SeqCst);
        let mut complete = true;
        let values: Vec<String> = crate::api_keys::REGISTRY
            .iter()
            .filter_map(|e| match self.secrets.get(e.env_name) {
                Ok(v) => v,
                Err(_) => {
                    complete = false;
                    None
                }
            })
            .collect();
        let values = Arc::new(values);
        let mut slot = self.stored.lock().unwrap();
        // A card that stored a token while this read ran bumped the generation: this snapshot may predate it.
        if complete && self.stored_gen.load(Ordering::SeqCst) == generation {
            *slot = Some((Instant::now(), values.clone()));
        }
        values
    }

    /// Forgets the cached snapshot of the store and makes any read still running drop its result.
    pub(super) fn invalidate_stored(&self) {
        self.stored_gen.fetch_add(1, Ordering::SeqCst);
        *self.stored.lock().unwrap() = None;
    }
}
