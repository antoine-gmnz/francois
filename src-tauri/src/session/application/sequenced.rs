//! One turn's ordered publication into the runtime sink.
use super::*;

/// Numbers a turn's events (1, 2, 3, …) so the owner's reducer can order and
/// de-duplicate them. The counter lock is held across the publication, so two
/// publishers of the same turn can never reach the sink out of order.
pub(crate) struct SequencedSink {
    scope: RuntimeScope,
    sink: Arc<dyn RuntimeEventSink>,
    sequence: Mutex<u64>,
}

impl SequencedSink {
    pub(crate) fn new(scope: RuntimeScope, sink: Arc<dyn RuntimeEventSink>) -> Self {
        Self {
            scope,
            sink,
            sequence: Mutex::new(0),
        }
    }

    pub(crate) fn publish(&self, event: RuntimeEvent) -> Result<ApplyOutcome, AppError> {
        let mut sequence = self.sequence.lock().unwrap();
        *sequence += 1;
        self.sink.publish(RuntimeEventEnvelope {
            scope: self.scope.clone(),
            sequence: *sequence,
            event,
        })
    }

    /// Publish and report whether the turn is still live. A `Stale` or `Closed`
    /// outcome means the owner no longer wants this turn's events, so the
    /// producer must stop. A projection error ends the turn explicitly (its
    /// terminal event is best effort: a replaced owner refuses it).
    pub(crate) fn send(&self, event: RuntimeEvent) -> bool {
        match self.publish(event) {
            Ok(ApplyOutcome::Applied | ApplyOutcome::Duplicate) => true,
            Ok(ApplyOutcome::Stale | ApplyOutcome::Closed) => false,
            Err(error) => {
                let _ = self.publish(RuntimeEvent::TurnFailed(error));
                false
            }
        }
    }
}
