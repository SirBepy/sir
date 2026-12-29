//! `attention_queue`: the one read of what waits on Joe. The desktop and Joe's phone read it (a P row
//! in `TRANSPORT_TABLE`); a paired machine never does, since it spans every project of this machine
//! (`remote_transport_table/tests.rs` pins it).

use super::queue_now;
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use std::sync::Arc;

pub fn register_attention(router: &mut Router, state: Arc<DaemonState>) {
    router.register("attention_queue", move |_params, _ctx| {
        let state = state.clone();
        async move {
            let queue = queue_now(&state).await.map_err(RpcError::internal)?;
            serde_json::to_value(&queue).map_err(|e| RpcError::internal(e.to_string()))
        }
    });
}
