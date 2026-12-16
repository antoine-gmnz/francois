//! jira-multi-account FR-33: the lists one connection answered last — its tickets, one entry per
//! mapping, and its epics (jira-epic-cohorte FR-1a). Memory only, for [`LIST_TTL`]; an error is
//! never kept.

use super::list::LIST_TTL;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

/// What one connection answered last, by what was asked of it.
pub struct ListCache<T> {
    held: Mutex<Held<T>>,
}

impl<T> Default for ListCache<T> {
    fn default() -> Self {
        ListCache {
            held: Mutex::new(Held {
                clock: 0,
                cleared: 0,
                entries: HashMap::new(),
            }),
        }
    }
}

struct Held<T> {
    /// Counts requests and clears, to tell which came first.
    clock: u64,
    /// What was asked before this is not kept after it.
    cleared: u64,
    entries: HashMap<String, Entry<T>>,
}

struct Entry<T> {
    /// The request, or the [`ListCache::forget`], it comes from.
    asked: u64,
    answer: Option<(String, Instant, T)>,
}

impl<T: Clone> ListCache<T> {
    fn held(&self) -> MutexGuard<'_, Held<T>> {
        self.held.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Taken just before a request: its answer is kept only if nothing newer happened since.
    pub fn asked(&self) -> u64 {
        let mut h = self.held();
        h.clock += 1;
        h.clock
    }

    pub fn get(&self, key: &str, query: &str, now: Instant) -> Option<T> {
        match &self.held().entries.get(key)?.answer {
            Some((q, at, answer)) if q == query && now.duration_since(*at) < LIST_TTL => {
                Some(answer.clone())
            }
            _ => None,
        }
    }

    pub fn put(&self, key: &str, query: String, asked: u64, now: Instant, answer: &T) {
        let mut h = self.held();
        let newest = h.entries.get(key).map_or(0, |e| e.asked).max(h.cleared);
        if asked > newest {
            let answer = Some((query, now, answer.clone()));
            h.entries.insert(key.to_string(), Entry { asked, answer });
        }
    }

    /// Refresh, on one mapping. An answer still on its way was asked before: it is not kept.
    pub fn forget(&self, key: &str) {
        let asked = self.asked();
        let entry = Entry {
            asked,
            answer: None,
        };
        self.held().entries.insert(key.to_string(), entry);
    }

    /// Settings saved, or the connection's token changed or went (FR-7): the next list asks Jira.
    pub fn clear(&self) {
        let mut h = self.held();
        h.clock += 1;
        h.cleared = h.clock;
        h.entries.clear();
    }
}
