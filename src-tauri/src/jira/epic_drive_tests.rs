//! jira-epic-cohorte FR-15 – FR-23 over a fake world: cohorte's tickets and features, the hosts,
//! and the order of every command.

use super::*;
use crate::cohorte::{parse_feature, parse_ticket};
use crate::jira::epic_stop::DriveFacts;
use crate::orchestrator::persist::{normalize_on_load, parse_record, write_record};
use crate::orchestrator::ticket::testutil::{epic_config, ticket_step, ROOT};
use serde_json::{json, Value};
use FleetStepState::*;

const O: &str = "o";
const RECENT: &str = "2026-12-15T10:00:00Z";

#[derive(Default, Clone)]
struct World {
    tickets: Vec<Value>,
    features: Vec<Value>,
    /// (key, session id, parent)
    hosts: Vec<(String, String, String)>,
    log: Vec<String>,
    /// What the fake `gh` says of each PR number (FRAN-113).
    github: HashMap<u64, PullRequestState>,
    /// What cohorte's kept documents say of each feature's drive (FRAN-113).
    drives: HashMap<String, DriveFacts>,
}

impl World {
    fn count(&self, prefix: &str) -> usize {
        self.log.iter().filter(|l| l.starts_with(prefix)).count()
    }
    fn status(&mut self, id: &str, status: &str) {
        for t in self.tickets.iter_mut().filter(|t| t["id"] == id) {
            t["status"] = json!(status);
        }
    }
    /// The user types `yes` at every CP0.
    fn cp0(&mut self) {
        for t in &mut self.tickets {
            if t["status"] == "validate" {
                t["status"] = json!("backlog");
            }
        }
    }
    fn view(&self) -> RootView {
        RootView {
            root: ROOT.into(),
            version: Some("4.3.0".into()),
            tickets: self
                .tickets
                .iter()
                .filter_map(|t| parse_ticket(t).ok())
                .collect(),
            phases: Default::default(),
            snapshotted: true,
            features: self
                .features
                .iter()
                .filter_map(|f| parse_feature(f).ok())
                .map(|f| (f.ticket_id.clone(), f))
                .collect(),
        }
    }
}

struct Fake {
    world: Mutex<World>,
    fleet: Mutex<Option<PersistedFleet>>,
    fail: Mutex<HashMap<&'static str, AppError>>,
    /// Commands left before the process dies; `None`: it never does.
    budget: Mutex<Option<usize>>,
    now: Mutex<u64>,
    ambiguous: Mutex<bool>,
    /// Why the ticket's route is not clear (§7); the root each ask was made with.
    route: Mutex<Option<AppError>>,
    asked: Mutex<Vec<String>>,
    /// The id `create` answers instead of cohorte's own; `Some(None)`: no document.
    create_id: Mutex<Option<Option<String>>>,
    behind: Mutex<Option<u32>>,
    /// The app has not read the root yet (just started).
    unread: Mutex<bool>,
    /// What happens to the fleet while `git fetch` runs (a *Stop all*, a limit change).
    during_fetch: Mutex<Option<fn(&mut PersistedFleet)>>,
    /// The same while `cohorte create` runs (a *Drop* on a step).
    during_create: Mutex<Option<fn(&mut PersistedFleet)>>,
}

impl Fake {
    fn new(world: World, fleet: PersistedFleet) -> Self {
        Fake {
            world: Mutex::new(world),
            fleet: Mutex::new(Some(fleet)),
            fail: Mutex::default(),
            budget: Mutex::new(None),
            now: Mutex::new(10_000),
            ambiguous: Mutex::new(false),
            route: Mutex::new(None),
            asked: Mutex::default(),
            create_id: Mutex::new(None),
            behind: Mutex::new(Some(2)),
            unread: Mutex::new(false),
            during_fetch: Mutex::new(None),
            during_create: Mutex::new(None),
        }
    }
    fn alive(&self) -> bool {
        *self.budget.lock().unwrap() != Some(0)
    }
    /// One command: refused once the process is dead or when told to fail; else logged, and the
    /// budget spent.
    fn command(&self, name: &'static str, line: String) -> Result<(), AppError> {
        if !self.alive() {
            return Err(AppError::new(ErrorCode::Internal, "the process is dead"));
        }
        if let Some(e) = self.fail.lock().unwrap().get(name) {
            self.world.lock().unwrap().log.push(format!("{line} ✗"));
            return Err(e.clone());
        }
        self.world.lock().unwrap().log.push(line);
        if let Some(b) = self.budget.lock().unwrap().as_mut() {
            *b -= 1;
        }
        Ok(())
    }
    fn fails(&self, name: &'static str, e: AppError) {
        self.fail.lock().unwrap().insert(name, e);
    }
    fn heals(&self, name: &str) {
        self.fail.lock().unwrap().remove(name);
    }
    fn later(&self, ms: u64) {
        *self.now.lock().unwrap() += ms;
    }
    fn fleet(&self) -> PersistedFleet {
        self.fleet.lock().unwrap().clone().unwrap()
    }
    fn step(&self, i: usize) -> FleetStep {
        self.fleet().steps[i].clone()
    }
    fn log(&self) -> Vec<String> {
        self.world.lock().unwrap().log.clone()
    }
    fn hold(&self, i: usize) -> Option<TicketHold> {
        self.step(i).cohorte.and_then(|c| c.hold)
    }
    /// cohorte's poller saw the world: `epic_fleet` projects it, as in the app.
    fn event(&self) {
        let view = self.world.lock().unwrap().view();
        let now = self.now();
        self.with_fleet(O, &mut |f| projection::project(f, &view, now));
    }
}

impl EpicIo for Fake {
    fn orchestrators(&self) -> Vec<String> {
        vec![O.into()]
    }
    fn with_fleet(&self, id: &str, f: &mut dyn FnMut(&mut PersistedFleet) -> bool) -> bool {
        if id != O || !self.alive() {
            return false; // a dead process saves nothing
        }
        let mut g = self.fleet.lock().unwrap();
        let Some(fleet) = g.as_mut() else {
            return false;
        };
        f(fleet);
        true
    }
    fn documents(&self, _root: &str) -> Result<RootView, AppError> {
        self.command("documents", "list".into())?;
        Ok(self.world.lock().unwrap().view())
    }
    fn view(&self, _root: &str) -> Option<RootView> {
        let mut v = self.alive().then(|| self.world.lock().unwrap().view())?;
        v.snapshotted = !*self.unread.lock().unwrap();
        Some(v)
    }
    fn create(&self, _root: &str, draft: &TicketCreateDraft) -> Result<Option<String>, AppError> {
        self.command("create", format!("create {}", draft.title))?;
        if let Some(meanwhile) = *self.during_create.lock().unwrap() {
            meanwhile(self.fleet.lock().unwrap().as_mut().unwrap());
        }
        let own = link::expected_id(&draft.title);
        let answered = self.create_id.lock().unwrap().clone();
        let id = answered.clone().flatten().unwrap_or(own);
        self.world.lock().unwrap().tickets.push(json!({
            "id": id, "title": draft.title, "status": "validate", "updated": RECENT
        }));
        Ok(answered.unwrap_or(Some(id)))
    }
    fn fetch(&self, _root: &str) -> Result<(), AppError> {
        self.command("fetch", "fetch".into())?;
        if let Some(meanwhile) = *self.during_fetch.lock().unwrap() {
            meanwhile(self.fleet.lock().unwrap().as_mut().unwrap());
        }
        Ok(())
    }
    fn behind(&self, dir: &str, branch: &str) -> Option<u32> {
        self.world
            .lock()
            .unwrap()
            .log
            .push(format!("behind {dir} {branch}"));
        *self.behind.lock().unwrap()
    }
    fn take(&self, _root: &str, id: &str) -> Result<(), AppError> {
        self.command("take", format!("take {id}"))?;
        let mut w = self.world.lock().unwrap();
        w.status(id, "framing");
        w.features.push(json!({
            "id": id, "ticketId": id, "phase": "framing", "updatedAt": RECENT,
            "branch": format!("feat/{id}"), "worktree": format!("/w/orbit/.worktrees/{id}")
        }));
        Ok(())
    }
    /// Retry relaunches a failed feature's drive (FR-43a); at `pr`, after a merge, cohorte
    /// closes it (FR-47).
    fn autopilot(&self, _root: &str, id: &str) -> Result<(), AppError> {
        self.command("autopilot", format!("autopilot {id}"))?;
        let mut w = self.world.lock().unwrap();
        for f in w.features.iter_mut().filter(|f| f["id"] == id) {
            if f["phase"] == "pr" {
                f["phase"] = json!("closing");
            } else {
                f["phase"] = json!("autopilot");
                f["updatedAt"] = json!(RECENT);
            }
        }
        Ok(())
    }
    fn account(&self, _root: &str) -> Option<String> {
        Some("acc-default".into())
    }
    fn route_error(&self, ticket: &TicketRef, root: &str) -> Option<AppError> {
        self.asked.lock().unwrap().push(root.to_string());
        if let Some(e) = self.route.lock().unwrap().clone() {
            return Some(e);
        }
        (*self.ambiguous.lock().unwrap()).then(|| {
            super::super::roots::ambiguous_key(
                super::super::project_of(&ticket.key),
                &["a.atlassian.net".into(), "b.atlassian.net".into()],
            )
        })
    }
    fn draft(
        &self,
        ticket: &TicketRef,
        _root: &str,
        name: &str,
    ) -> Result<TicketCreateDraft, AppError> {
        self.command("draft", format!("jira {}", ticket.key))?;
        let src = bridge::DraftSource {
            key: ticket.key.clone(),
            url: ticket.url.clone(),
            type_name: "Story".into(),
            description: String::new(),
            criteria: vec![],
            reporter: None,
            priority: None,
        };
        Ok(bridge::draft(&src, name)?.action)
    }
    fn live_host(&self, ticket: &TicketRef) -> Option<String> {
        let w = self.world.lock().unwrap();
        w.hosts
            .iter()
            .find(|h| h.0 == ticket.key)
            .map(|h| h.1.clone())
    }
    fn host(&self, r: &HostRequest) -> Result<String, AppError> {
        self.command("host", format!("host {}", r.ticket.key))?;
        let id = format!("h-{}", r.ticket.key);
        let host = (r.ticket.key.clone(), id.clone(), r.orchestrator_id.clone());
        self.world.lock().unwrap().hosts.push(host);
        Ok(id)
    }
    fn pr_states(
        &self,
        _root: &str,
        prs: &[PullRequest],
    ) -> Result<HashMap<u64, PullRequestState>, AppError> {
        let numbers: Vec<String> = prs.iter().map(|p| p.number.to_string()).collect();
        self.command("gh", format!("gh {}", numbers.join(",")))?;
        let w = self.world.lock().unwrap();
        Ok(prs
            .iter()
            .filter_map(|p| Some((p.number, *w.github.get(&p.number)?)))
            .collect())
    }
    /// cohorte closes the feature: `closing`, then the projection's row 3.
    fn drive(&self, _root: &str, id: &str) -> Option<DriveFacts> {
        self.world.lock().unwrap().drives.get(id).cloned()
    }
    fn pause(&self, _root: &str, id: &str) -> Result<(), AppError> {
        self.command("pause", format!("pause {id}"))
    }
    fn now(&self) -> u64 {
        *self.now.lock().unwrap()
    }
}

/// A ticket step of the accepted plan, not filed yet.
fn planned(index: u32) -> FleetStep {
    let mut s = ticket_step(index, Queued, "x");
    s.step.ticket.as_mut().unwrap().cohorte_id = None;
    s.step.name = format!("step {index}");
    s
}

fn fleet(max_parallel: u32, steps: Vec<FleetStep>) -> PersistedFleet {
    let mut config = epic_config();
    config.limits.max_parallel = max_parallel;
    PersistedFleet {
        config,
        paused: false,
        steps,
    }
}

fn fake(steps: Vec<FleetStep>) -> Fake {
    Fake::new(World::default(), fleet(2, steps))
}

fn id(i: usize) -> String {
    format!("orb-{i}-step-{i}")
}

fn cohorte_id(f: &Fake, i: usize) -> Option<String> {
    f.step(i).step.ticket.and_then(|t| t.cohorte_id)
}

// ---------- FR-17: filing ----------

#[test]
fn an_accepted_plan_is_filed_in_order_and_waits_for_cp0() {
    let f = fake(vec![planned(1), planned(2)]);
    Driver::default().pass(&f, O);
    assert_eq!(
        f.log(),
        [
            "list",
            "jira ORB-1",
            "create ORB-1 step 1",
            "list",
            "jira ORB-2",
            "create ORB-2 step 2",
        ]
    );
    assert_eq!(cohorte_id(&f, 0), Some(id(1)));
    assert_eq!(cohorte_id(&f, 1), Some(id(2)));
    let t = f.step(0).step.ticket.unwrap();
    assert_eq!(t.account_id.as_deref(), Some("acc-default"), "FR-22");
    // Filed in `validate`: the CP0 hold, and nothing taken.
    assert_eq!(f.hold(0), Some(TicketHold::Cp0));
    assert_eq!(f.step(0).state, Queued);
}

#[test]
fn a_ticket_cohorte_already_has_is_adopted_and_a_rejected_one_filed_again() {
    let mut w = World::default();
    w.tickets.push(json!({"id": "orb-1-by-hand", "title": "ORB-1 by hand", "status": "backlog", "updated": RECENT}));
    w.tickets.push(
        json!({"id": "orb-2-old", "title": "ORB-2 old", "status": "rejected", "updated": RECENT}),
    );
    let f = Fake::new(w, fleet(2, vec![planned(1), planned(2)]));
    Driver::default().pass(&f, O);
    assert_eq!(cohorte_id(&f, 0).as_deref(), Some("orb-1-by-hand"));
    assert_eq!(cohorte_id(&f, 1), Some(id(2)));
    assert_eq!(f.world.lock().unwrap().count("create"), 1, "only ORB-2");
}

#[test]
fn an_ambiguous_key_is_never_looked_up_nor_created() {
    let f = fake(vec![planned(1)]);
    *f.ambiguous.lock().unwrap() = true;
    *f.budget.lock().unwrap() = None;
    let d = Driver::default();
    d.pass(&f, O);
    assert!(f.log().is_empty(), "{:?}", f.log());
    assert_eq!(f.hold(0), Some(TicketHold::NotFiled));
    let e = f.step(0).cohorte.unwrap().hold_error.unwrap();
    assert_eq!(e.code, ErrorCode::JiraCohorteAmbiguous);
    assert_eq!(f.step(0).state, Queued, "held, not failed");
}

fn route_gone(code: ErrorCode, message: &str) -> AppError {
    AppError::new(code, message)
}

#[test]
fn a_route_that_is_gone_holds_the_step_and_nothing_is_adopted_or_created() {
    for (code, message) in [
        (
            ErrorCode::JiraProjectNotMapped,
            "This Jira project is not mapped.",
        ),
        (ErrorCode::JiraNotConnected, "work: Disconnected."),
        (
            ErrorCode::InvalidInput,
            "ORB now maps to another repository: plan it again.",
        ),
    ] {
        // A cohorte ticket carrying the key is there, and must not be taken for the ticket's.
        let mut w = World::default();
        w.tickets.push(
            json!({"id": "orb-1-elsewhere", "title": "ORB-1 elsewhere", "status": "backlog", "updated": RECENT}),
        );
        let f = Fake::new(w, fleet(2, vec![planned(1)]));
        *f.route.lock().unwrap() = Some(route_gone(code, message));
        Driver::default().pass(&f, O);
        assert!(f.log().is_empty(), "{code:?}: {:?}", f.log());
        assert_eq!(f.hold(0), Some(TicketHold::NotFiled));
        let e = f.step(0).cohorte.unwrap().hold_error.unwrap();
        assert_eq!((e.code, e.message.as_str()), (code, message));
        assert_eq!(cohorte_id(&f, 0), None);
        assert_eq!(f.step(0).state, Queued, "held, not failed");
        assert_eq!(
            *f.asked.lock().unwrap(),
            [ROOT],
            "asked with the step's root"
        );
    }
}

#[test]
fn a_filed_step_goes_on_whatever_its_route_says() {
    let (f, d) = filed(vec![planned(1)]);
    *f.route.lock().unwrap() = Some(route_gone(ErrorCode::JiraNotConnected, "gone"));
    f.asked.lock().unwrap().clear();
    d.pass(&f, O);
    assert!(
        f.asked.lock().unwrap().is_empty(),
        "never asked for a filed step"
    );
    assert_eq!(
        f.world.lock().unwrap().count("take"),
        1,
        "§7: a filed one goes on"
    );
}

#[test]
fn a_mismatched_id_holds_the_step_and_is_not_filed_again_by_itself() {
    let f = fake(vec![planned(1)]);
    *f.create_id.lock().unwrap() = Some(Some("something-else".into()));
    let d = Driver::default();
    d.pass(&f, O);
    assert_eq!(f.hold(0), Some(TicketHold::NotFiled));
    let e = f.step(0).cohorte.unwrap().hold_error.unwrap();
    assert_eq!(e.code, ErrorCode::JiraCohorteIdMismatch);
    assert_eq!(cohorte_id(&f, 0), None);
    f.later(3_600_000);
    d.pass(&f, O);
    assert_eq!(
        f.world.lock().unwrap().count("create"),
        1,
        "never twice by itself"
    );
}

#[test]
fn a_create_without_a_document_is_looked_up_rather_than_created_again() {
    let f = fake(vec![planned(1)]);
    *f.create_id.lock().unwrap() = Some(None);
    Driver::default().pass(&f, O);
    assert_eq!(cohorte_id(&f, 0), Some(id(1)));
    assert_eq!(f.world.lock().unwrap().count("create"), 1);
}

#[test]
fn a_failed_filing_is_retried_with_a_backoff_and_at_once_on_start_now() {
    let f = fake(vec![planned(1)]);
    f.fails("create", AppError::new(ErrorCode::CohorteCliFailed, "boom"));
    let d = Driver::default();
    d.pass(&f, O);
    assert_eq!(f.hold(0), Some(TicketHold::NotFiled));
    let creates = |f: &Fake| f.log().iter().filter(|l| l.starts_with("create")).count();
    assert_eq!(creates(&f), 1);
    f.later(59_000);
    d.pass(&f, O);
    assert_eq!(creates(&f), 1, "not before a minute");
    f.later(1_000);
    d.pass(&f, O);
    assert_eq!(creates(&f), 2, "after a minute");
    f.later(60_000);
    d.pass(&f, O);
    assert_eq!(creates(&f), 2, "then two");
    d.retry_now(O, &f.step(0).key);
    f.heals("create");
    d.pass(&f, O);
    assert_eq!(cohorte_id(&f, 0), Some(id(1)));
    assert_eq!(
        f.hold(0),
        Some(TicketHold::Cp0),
        "the notFiled hold is gone"
    );
}

#[test]
fn backoff_goes_from_one_to_ten_minutes() {
    let m = 60_000;
    let all: Vec<u64> = (1..=7).map(backoff_ms).collect();
    assert_eq!(all, [m, 2 * m, 4 * m, 8 * m, 10 * m, 10 * m, 10 * m]);
}

#[test]
fn filing_goes_on_while_the_fleet_is_paused_and_nothing_starts() {
    let mut fl = fleet(2, vec![planned(1)]);
    fl.paused = true;
    let f = Fake::new(World::default(), fl);
    let d = Driver::default();
    d.pass(&f, O);
    assert!(cohorte_id(&f, 0).is_some());
    f.world.lock().unwrap().cp0();
    f.event();
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("fetch"), 0);
}

// ---------- FR-19: starting ----------

/// Filed, then CP0 answered: the log starts at the start.
fn filed(steps: Vec<FleetStep>) -> (Fake, Driver) {
    let f = fake(steps);
    let d = Driver::default();
    d.pass(&f, O);
    f.world.lock().unwrap().cp0();
    f.event();
    f.world.lock().unwrap().log.clear();
    (f, d)
}

#[test]
fn the_commands_run_in_the_exact_order_fetch_take_host() {
    let (f, d) = filed(vec![planned(1)]);
    d.pass(&f, O);
    let one = id(1);
    // The fresh look (FR-18), then fetch, take, host.
    assert_eq!(
        f.log(),
        [
            "list".to_string(),
            "fetch".into(),
            format!("take {one}"),
            "host ORB-1".into()
        ]
    );
    let s = f.step(0);
    assert_eq!(s.state, Active);
    assert!(!s.starting);
    assert_eq!(s.session_id.as_deref(), Some("h-ORB-1"));
    let w = f.world.lock().unwrap();
    assert_eq!(w.hosts[0].2, O, "parentId is the orchestrator");
}

#[test]
fn no_take_after_a_failed_fetch_and_the_fetch_is_tried_again_by_itself() {
    let (f, d) = filed(vec![planned(1)]);
    f.fails("fetch", AppError::new(ErrorCode::Internal, "no network"));
    d.pass(&f, O);
    assert_eq!(f.log(), ["list", "fetch ✗"]);
    assert_eq!(f.hold(0), Some(TicketHold::FetchFailed));
    let s = f.step(0);
    assert_eq!(
        (s.state, s.starting),
        (Queued, false),
        "the slot is free again"
    );
    d.pass(&f, O);
    assert_eq!(
        f.world.lock().unwrap().count("fetch"),
        1,
        "not before its backoff"
    );
    f.heals("fetch");
    f.later(60_000);
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("take"), 1);
    assert_eq!(f.step(0).state, Active);
    assert_eq!(f.hold(0), None);
}

#[test]
fn a_failed_fetch_is_tried_again_at_once_after_a_restart() {
    let (f, d) = filed(vec![planned(1)]);
    f.fails("fetch", AppError::new(ErrorCode::Internal, "no network"));
    d.pass(&f, O);
    f.heals("fetch");
    drop(d);
    let mut fl = f.fleet();
    fl.paused = false;
    *f.fleet.lock().unwrap() = Some(fl);
    Driver::default().pass(&f, O); // a new process remembers no backoff
    assert_eq!(f.step(0).state, Active);
}

#[test]
fn a_failed_take_is_not_retried_by_itself_only_by_start_now() {
    let (f, d) = filed(vec![planned(1)]);
    f.fails(
        "take",
        AppError::new(ErrorCode::CohortePersonOnly, "type yes"),
    );
    d.pass(&f, O);
    assert_eq!(f.hold(0), Some(TicketHold::TakeFailed));
    let e = f.step(0).cohorte.unwrap().hold_error.unwrap();
    assert_eq!(
        e.detail.unwrap()["command"],
        format!("cohorte take {}", id(1)),
        "exit 5 says what to type"
    );
    f.later(3_600_000);
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("take"), 1, "never by itself");
    // Start now: the queue reserves it, the driver runs it.
    f.heals("take");
    let key = f.step(0).key;
    let mut fl = f.fleet();
    queue::reserve_now(&mut fl, &key, 0, false).unwrap();
    *f.fleet.lock().unwrap() = Some(fl);
    d.start_reserved(&f, O, &key);
    assert_eq!(f.step(0).state, Active);
    assert_eq!(f.world.lock().unwrap().count("take"), 2);
    assert_eq!(f.hold(0), None);
}

#[test]
fn an_abandoned_ticket_back_in_backlog_is_not_taken_again_by_itself() {
    let (f, d) = filed(vec![planned(1)]);
    d.pass(&f, O);
    assert_eq!(f.step(0).state, Active);
    // Abandoned in cohorte: the feature stops, the ticket goes back to backlog.
    {
        let mut w = f.world.lock().unwrap();
        let one = id(1);
        w.status(&one, "backlog");
        w.features[0]["phase"] = json!("abandoned");
        w.features[0]["updatedAt"] = json!("2026-12-15T11:00:00Z");
    }
    let view = f.world.lock().unwrap().view();
    f.with_fleet(O, &mut |fl| projection::project(fl, &view, 20_000));
    assert_eq!(f.step(0).state, Failed);
    f.later(3_600_000);
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("take"), 1);
    assert_eq!(f.step(0).state, Failed);
}

#[test]
fn a_ticket_abandoned_between_reservation_and_take_is_looked_at_again() {
    let (f, d) = filed(vec![planned(1)]);
    // The fleet's last projection still says backlog, the fresh documents say abandoned.
    f.world.lock().unwrap().features.push(json!({
        "id": id(1), "ticketId": id(1), "phase": "abandoned", "updatedAt": RECENT
    }));
    let view_backlog = {
        let mut v = f.world.lock().unwrap().view();
        v.features.clear();
        v
    };
    f.with_fleet(O, &mut |fl| projection::project(fl, &view_backlog, 10_000));
    assert_eq!(f.step(0).state, Queued);
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("fetch"), 0, "{:?}", f.log());
    assert_eq!(f.step(0).state, Failed);
    assert!(!f.step(0).starting);
}

#[test]
fn a_ticket_taken_by_hand_is_not_taken_twice() {
    let (f, d) = filed(vec![planned(1)]);
    f.world.lock().unwrap().features.push(json!({
        "id": id(1), "ticketId": id(1), "phase": "framing", "updatedAt": RECENT
    }));
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("take"), 0);
    assert_eq!(f.step(0).state, Active);
    assert_eq!(
        f.step(0).session_id.as_deref(),
        Some("h-ORB-1"),
        "adopted, then hosted"
    );
}

#[test]
fn slots_and_dependencies_decide_what_starts() {
    let mut two = planned(2);
    two.after_keys = vec![planned(1).key];
    let f = fake(vec![planned(1), two, planned(3)]);
    let mut fl = f.fleet();
    fl.config.limits.max_parallel = 1;
    *f.fleet.lock().unwrap() = Some(fl);
    let d = Driver::default();
    d.pass(&f, O);
    f.world.lock().unwrap().cp0();
    f.event();
    d.pass(&f, O);
    let w = f.world.lock().unwrap().clone();
    assert_eq!(w.count("take"), 1, "{:?}", w.log);
    assert!(w.log.contains(&format!("take {}", id(1))));
}

#[test]
fn behind_is_counted_after_each_fetch() {
    let (f, d) = filed(vec![planned(1), planned(2)]);
    d.pass(&f, O); // ORB-1 and ORB-2 start; the second fetch sees ORB-1's worktree
    assert_eq!(f.step(0).cohorte.unwrap().behind, Some(2));
    *f.behind.lock().unwrap() = None; // no origin/HEAD
    let mut fl = f.fleet();
    fl.steps.push(planned(3));
    *f.fleet.lock().unwrap() = Some(fl);
    d.pass(&f, O);
    f.world.lock().unwrap().cp0();
    f.event();
    let mut fl = f.fleet();
    fl.config.limits.max_parallel = 3;
    *f.fleet.lock().unwrap() = Some(fl);
    d.pass(&f, O);
    assert_eq!(
        f.step(0).cohorte.unwrap().behind,
        None,
        "absent without origin/HEAD"
    );
}

// ---------- FR-21: the host ----------

#[test]
fn a_live_host_is_used_as_it_is_and_none_is_created() {
    let (f, d) = filed(vec![planned(1)]);
    f.world
        .lock()
        .unwrap()
        .hosts
        .push(("ORB-1".into(), "mine".into(), String::new()));
    d.pass(&f, O);
    assert_eq!(f.step(0).session_id.as_deref(), Some("mine"));
    assert_eq!(f.world.lock().unwrap().count("host"), 0);
}

#[test]
fn a_host_that_cannot_be_created_fails_nothing_and_is_not_retried_by_itself() {
    let (f, d) = filed(vec![planned(1)]);
    f.fails("host", AppError::new(ErrorCode::Internal, "no"));
    d.pass(&f, O);
    d.pass(&f, O);
    assert_eq!(f.step(0).state, Active);
    assert_eq!(f.step(0).session_id, None);
    assert_eq!(f.world.lock().unwrap().count("host"), 1);
}

#[test]
fn a_removed_host_is_not_created_again() {
    let (f, d) = filed(vec![planned(1)]);
    d.pass(&f, O);
    f.with_fleet(O, &mut |fl| queue::host_removed(fl, "h-ORB-1"));
    f.world.lock().unwrap().hosts.clear();
    Driver::default().pass(&f, O);
    assert_eq!(f.step(0).state, Active);
    assert_eq!(f.step(0).session_id, None);
    assert_eq!(f.world.lock().unwrap().count("host"), 1);
}

// ---------- FR-17, FR-18: a stop between any two commands ----------

/// What a restart makes of the fleet as it was last saved: written, read back, normalized, then
/// *Resume*.
fn restarted(fleet: PersistedFleet) -> PersistedFleet {
    let mut rec = json!({});
    write_record(&mut rec, None, None, Some(&fleet));
    let mut f = normalize_on_load(parse_record(&rec).2.unwrap(), |_| false, 50_000);
    f.paused = false;
    f
}

fn run_to_the_end(f: &Fake, d: &Driver) {
    f.event();
    d.pass(f, O);
    f.world.lock().unwrap().cp0();
    f.event();
    d.pass(f, O);
    f.event();
    d.pass(f, O);
}

#[test]
fn a_stop_between_any_two_commands_makes_no_duplicate_ticket_or_session() {
    let full = {
        let f = fake(vec![planned(1)]);
        run_to_the_end(&f, &Driver::default());
        f.log().iter().filter(|l| !l.starts_with("behind")).count()
    };
    assert!(full >= 6, "list, jira, create, list, fetch, take, host");
    for k in 1..=full {
        let f = fake(vec![planned(1)]);
        *f.budget.lock().unwrap() = Some(k);
        run_to_the_end(&f, &Driver::default());
        // The process died after its k-th command. Another one starts from what was saved.
        let world = f.world.lock().unwrap().clone();
        let again = Fake::new(world, restarted(f.fleet()));
        run_to_the_end(&again, &Driver::default());
        let w = again.world.lock().unwrap();
        let tickets = w
            .tickets
            .iter()
            .filter(|t| t["title"].as_str().unwrap().starts_with("ORB-1 "))
            .count();
        assert_eq!(tickets, 1, "k={k}: {:?}", w.log);
        assert_eq!(w.features.len(), 1, "k={k}: one take: {:?}", w.log);
        assert_eq!(w.hosts.len(), 1, "k={k}: one host: {:?}", w.log);
        drop(w);
        let s = again.step(0);
        assert_eq!(s.state, Active, "k={k}");
        assert_eq!(s.session_id.as_deref(), Some("h-ORB-1"), "k={k}");
    }
}

// ---------- the worker's timer and its triggers ----------

#[test]
fn a_retry_that_fell_due_never_wakes_the_worker_again() {
    let f = fake(vec![planned(1)]);
    f.fails("create", AppError::new(ErrorCode::CohorteCliFailed, "boom"));
    let d = Driver::default();
    d.pass(&f, O);
    assert_eq!(d.next_due(f.now()), Some(f.now() + 60_000));
    // The step is dropped meanwhile: its retry is never consumed.
    f.with_fleet(O, &mut |fl| {
        fl.steps[0].state = Dropped;
        true
    });
    f.later(60_000);
    d.pass(&f, O);
    assert_eq!(d.next_due(f.now()), None, "no hot loop on a past date");
}

#[test]
fn a_pass_reads_the_documents_itself_and_does_not_wait_for_the_projection() {
    let f = fake(vec![planned(1)]);
    let d = Driver::default();
    d.pass(&f, O);
    f.world.lock().unwrap().cp0(); // no event: epic_fleet has not projected yet
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("take"), 1);
}

#[test]
fn no_host_is_tried_before_cohorte_has_read_the_root() {
    let (f, d) = filed(vec![planned(1)]);
    *f.unread.lock().unwrap() = true;
    f.fails(
        "host",
        AppError::new(ErrorCode::CohorteNotDetected, "not yet"),
    );
    d.pass(&f, O);
    assert_eq!(f.step(0).session_id, None);
    *f.unread.lock().unwrap() = false;
    f.heals("host");
    d.pass(&f, O);
    assert_eq!(f.step(0).session_id.as_deref(), Some("h-ORB-1"));
}

#[test]
fn a_mismatched_id_is_not_filed_again_after_a_restart_either() {
    let f = fake(vec![planned(1)]);
    *f.create_id.lock().unwrap() = Some(Some("something-else".into()));
    Driver::default().pass(&f, O);
    let again = Driver::default();
    again.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("create"), 1);
    // Start now tries again.
    *f.create_id.lock().unwrap() = None;
    again.retry_now(O, &f.step(0).key);
    again.pass(&f, O);
    assert_eq!(cohorte_id(&f, 0), Some(id(1)));
}

// ---------- FR-43a: Retry ----------

/// The step is active, then cohorte's feature fails.
fn failed_feature(steps: Vec<FleetStep>) -> (Fake, Driver) {
    let (f, d) = filed(steps);
    d.pass(&f, O);
    {
        let mut w = f.world.lock().unwrap();
        w.features[0]["phase"] = json!("failed");
    }
    f.event();
    assert_eq!(f.step(0).state, Failed);
    f.world.lock().unwrap().log.clear();
    (f, d)
}

fn reserve_retry(f: &Fake, key: &str) -> Result<(), AppError> {
    let mut fl = f.fleet();
    let r = crate::orchestrator::retry::reserve_retry(&mut fl, key).map(|_| ());
    *f.fleet.lock().unwrap() = Some(fl);
    r
}

#[test]
fn retry_sends_one_autopilot_and_the_step_is_active_again() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    reserve_retry(&f, &key).unwrap();
    assert!(f.step(0).starting);
    crate::jira::epic_retry::retry(&f, O, &key);
    assert_eq!(f.log(), [format!("autopilot {}", id(1))], "nothing else");
    let s = f.step(0);
    assert_eq!(s.state, Active, "FR-9");
    assert!(!s.starting && s.error.is_none());
}

#[test]
fn a_failed_spawn_leaves_the_step_failed_with_the_message_and_frees_the_slot() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    f.fails(
        "autopilot",
        AppError::new(ErrorCode::CohorteCliFailed, "cohorte: no worktree"),
    );
    reserve_retry(&f, &key).unwrap();
    assert_eq!(queue::slots_used(&f.fleet()), 1, "held while it is sent");
    crate::jira::epic_retry::retry(&f, O, &key);
    let s = f.step(0);
    assert_eq!(s.state, Failed);
    assert_eq!(s.error.unwrap().message, "cohorte: no worktree");
    assert!(!s.starting);
    assert_eq!(queue::slots_used(&f.fleet()), 0);
}

#[test]
fn retry_is_refused_when_abandoned_or_while_it_is_sent_and_ignores_the_pause() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    let mut fl = f.fleet();
    fl.paused = true;
    *f.fleet.lock().unwrap() = Some(fl);
    reserve_retry(&f, &key).unwrap();
    assert_eq!(
        reserve_retry(&f, &key).unwrap_err().code,
        ErrorCode::OrchStepNotFailed
    );
    // Abandoned: no Retry.
    let (g, _e) = failed_feature(vec![planned(1)]);
    g.world.lock().unwrap().features[0]["phase"] = json!("abandoned");
    g.event();
    let key = g.step(0).key;
    assert_eq!(
        reserve_retry(&g, &key).unwrap_err().code,
        ErrorCode::OrchStepNotFailed
    );
}

#[test]
fn a_retry_nobody_holds_any_more_sends_nothing() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    crate::jira::epic_retry::retry(&f, O, &key);
    assert!(f.log().is_empty());
}

// FRAN-113 (EP-9): the PR watch and *Stop all*, over the same fake world.
#[path = "epic_watch_tests.rs"]
mod watch;

// FRAN-103 review: the fixes of the driver's races.
#[path = "epic_drive_fixes_tests.rs"]
mod fixes;
