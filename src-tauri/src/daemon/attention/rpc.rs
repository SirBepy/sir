//! `attention_queue`: the one read of what waits on Joe. Desktop pipe only: it is absent from
//! `TRANSPORT_TABLE` on purpose, because it spans every project and a phone or a paired machine must
//! not read another machine's whole list (`remote_transport_table/tests.rs` pins it).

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
