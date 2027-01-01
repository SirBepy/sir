//! Settings snapshot fetch/replace, independent of any single session.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::settings_cache::SettingsCache;

/// `on_pushed` runs after every `set_settings` (the machine hub's settings sync
/// sends from there); a test that has no hub passes `|| {}`.
pub fn register_settings(router: &mut Router, cache: SettingsCache, on_pushed: impl Fn() + Send + Sync + 'static) {
    let on_pushed = std::sync::Arc::new(on_pushed);
    let cache_get = cache.clone();
    router.register("get_settings", move |_params, _ctx| {
        let cache = cache_get.clone();
        async move {
            let snap = cache.snapshot();
            serde_json::to_value(&snap).map_err(|e| RpcError::internal(e.to_string()))
        }
    });
    router.register("set_settings", move |params, _ctx| {
        let cache = cache.clone();
        let on_pushed = on_pushed.clone();
        async move {
            let v = params.unwrap_or(serde_json::Value::Null);
            let s: crate::types::Settings = serde_json::from_value(v)
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            cache.replace(s);
            on_pushed();
            Ok(serde_json::json!({"ok": true}))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::rpc::{ConnectionContext, Request};
    use crate::types::Settings;
    use serde_json::json;

    fn ctx() -> ConnectionContext {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        ConnectionContext::new(tx)
    }

    async fn push(router: &Router, s: &Settings) {
        let resp = router
            .dispatch(
                Request {
                    jsonrpc: "2.0".into(),
                    id: json!(1),
                    method: "set_settings".into(),
                    params: Some(serde_json::to_value(s).unwrap()),
                },
                ctx(),
            )
            .await;
        assert!(resp.error.is_none(), "set_settings failed: {:?}", resp.error);
    }

    /// Every push, changed or not, tells the machine hub, which decides what (if
    /// anything) a peer needs.
    #[tokio::test]
    async fn every_set_settings_runs_the_after_push_hook() {
        let pushed = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut router = Router::new();
        let counter = pushed.clone();
        register_settings(&mut router, SettingsCache::new(Settings::default()), move || {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
        push(&router, &Settings::default()).await;
        push(&router, &Settings::default()).await;
        assert_eq!(pushed.load(std::sync::atomic::Ordering::SeqCst), 2);
    }
}
