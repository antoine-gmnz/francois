//! jira-epic-cohorte FR-7: hands cohorte's documents to the fleets. Each time those of a root arrive
//! (cohorte-native-v4's events, whether the poller or `cohorte watch` drives them), the ticket steps
//! of that root are projected again, with no window open. It runs no command and writes nothing to
//! Jira: what starts a ticket is the driver's (FRAN-108).
//!
//! `jira` may name `cohorte` and `orchestrator`, never `session`: the fleets are reached through
//! [`FleetSlot`], which `session` fills.

use crate::cohorte::RootView;
use crate::orchestrator::persist::{FleetSlot, FleetStore};
use crate::orchestrator::projection;
use std::collections::BTreeSet;
use tauri::Manager;

fn feed(store: &dyn FleetStore, view: &RootView, now: u64) {
    store.update(&|fleet| projection::project(fleet, view, now));
}

/// Called once from `.setup()`. A thread of its own: the event is emitted by cohorte's poller, which
/// must not wait for the engine's lock.
pub fn start(app: &tauri::AppHandle) {
    use tauri::Listener;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    app.listen_any(crate::cohorte::EVENT_CHANNEL, move |event| {
        if let Some(root) = super::mirror::root_of_event(event.payload()) {
            let _ = tx.send(root);
        }
    });
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("epic-fleet".into())
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                // a burst of events for one poll is one pass
                let roots: BTreeSet<String> = std::iter::once(first).chain(rx.try_iter()).collect();
                for root in roots {
                    arrived(&app, &root);
                }
            }
        });
}

fn arrived(app: &tauri::AppHandle, root: &str) {
    let Some(store) = app.try_state::<FleetSlot>() else {
        return;
    };
    let view = crate::cohorte::view_for_dir(&app.state::<crate::cohorte::CohorteState>(), root);
    if let Some(view) = view {
        feed(store.0.as_ref(), &view, crate::ids::now_ms());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::{parse_feature, parse_ticket};
    use crate::orchestrator::persist::PersistedFleet;
    use crate::orchestrator::ticket::testutil::{epic_config, ticket_step, ROOT};
    use crate::orchestrator::FleetStepState;
    use serde_json::json;
    use std::sync::Mutex;

    struct Fleets(Mutex<Vec<PersistedFleet>>, Mutex<usize>);
    impl FleetStore for Fleets {
        fn update(&self, f: &dyn Fn(&mut PersistedFleet) -> bool) {
            for fleet in self.0.lock().unwrap().iter_mut() {
                if f(fleet) {
                    *self.1.lock().unwrap() += 1;
                }
            }
        }
    }

    #[test]
    fn the_documents_of_a_root_reach_every_fleet_that_has_a_ticket_there() {
        let fleet = |id: &str| PersistedFleet {
            config: epic_config(),
            paused: false,
            steps: vec![ticket_step(1, FleetStepState::Queued, id)],
        };
        let store = Fleets(Mutex::new(vec![fleet("a"), fleet("b")]), Mutex::new(0));
        let feature = json!({"id": "a", "ticketId": "a", "phase": "framing"});
        let view = RootView {
            root: ROOT.into(),
            version: None,
            tickets: ["a", "b"]
                .map(|id| {
                    parse_ticket(&json!({"id": id, "title": id, "status": "validate"})).unwrap()
                })
                .into(),
            phases: Default::default(),
            snapshotted: true,
            features: [("a".to_string(), parse_feature(&feature).unwrap())].into(),
        };
        feed(&store, &view, 5);
        let states: Vec<_> = store
            .0
            .lock()
            .unwrap()
            .iter()
            .map(|f| f.steps[0].state)
            .collect();
        assert_eq!(states, [FleetStepState::Active, FleetStepState::Queued]);
        assert_eq!(*store.1.lock().unwrap(), 2);
        feed(&store, &view, 6);
        assert_eq!(
            *store.1.lock().unwrap(),
            2,
            "the same documents change nothing"
        );
    }
}
