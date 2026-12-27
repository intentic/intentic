//! What the open sandbox's accounts have left, as the board's "Usage left" strip, its sheet and the model picker say it.
//! The daemon judges every account and pushes the whole of a provider's on `/events` as it moves (wire/capacity.rs), so
//! nothing here asks for it; what was last said is kept per sandbox, for a cold start to show at once.
//!
//! What a limit says beyond its figures is the web's (`features/chat/panel/capacity/`): one nothing spends is not
//! listed, nor one inside a spent one, nor a model's own slice nobody touched beside the plan's whole allowance.

use super::Client;
use super::link::now;
use crate::bridge::{AccountStanding, AccountUsage, Event, PlanLimit, ProviderUsage};
use crate::wire::Secs;
use crate::wire::capacity::{AccountFix, AccountState, CapacityAccount, ProviderCapacity};
use crate::wire::providers::{self, AllowanceGroup, NATIVE_PROVIDERS, UsageWindow, WindowGates};
use std::collections::{BTreeSet, HashSet};

/// A window read at this is empty, unless its provider rounds the figure.
const EMPTY: f64 = 100.0;

/// The groups listed first (`allowances/ids.ts`): a plan's whole allowance, then Google's own models before the ones it
/// resells.
const LEADING: [&str; 3] = ["plan", "gemini", "3p"];

fn usage_key(sandbox: &str) -> String {
    format!("usage:{sandbox}")
}

/// The open sandbox's accounts, and what its daemon has said of them since its link last said hello.
#[derive(Default)]
pub(super) struct Usage {
    sandbox: String,
    providers: Vec<ProviderUsage>,
    /// The providers heard since the hello. The daemon says every one it has at once, so any other still held when the
    /// next heartbeat comes was disconnected while the phone was away.
    heard: BTreeSet<String>,
    settled: bool,
}

fn millis(at: Secs) -> f64 {
    at.millis().0 as f64
}

/// Where a provider stands in the pickers' order, and what it is called.
fn known(provider: &str) -> (usize, &str) {
    NATIVE_PROVIDERS
        .iter()
        .enumerate()
        .find(|(_, (id, _))| *id == provider)
        .map_or((NATIVE_PROVIDERS.len(), provider), |(at, (_, label))| {
            (at, label)
        })
}

fn provider_usage(capacity: &ProviderCapacity) -> ProviderUsage {
    ProviderUsage {
        id: capacity.provider.clone(),
        label: known(&capacity.provider).1.to_owned(),
        next: capacity.placement.clone(),
        accounts: capacity.accounts.iter().map(account_usage).collect(),
    }
}

fn account_usage(account: &CapacityAccount) -> AccountUsage {
    let (state, until, reason) = match &account.state {
        AccountState::Ready { .. } => (AccountStanding::Ready, None, None),
        AccountState::Spent { reopens_at } => (AccountStanding::Spent, *reopens_at, None),
        AccountState::Blocked { fix, reason, until } => (
            match fix {
                AccountFix::Reconnect => AccountStanding::SignIn,
                AccountFix::Admin => AccountStanding::Admin,
                AccountFix::Verify => AccountStanding::Verify,
                AccountFix::Plan => AccountStanding::Plan,
                AccountFix::Wait | AccountFix::Other(_) => AccountStanding::Waiting,
            },
            *until,
            Some(reason.clone()).filter(|reason| !reason.trim().is_empty()),
        ),
        AccountState::Unknown => (AccountStanding::Unknown, None, None),
    };
    let (measured_at, limits) = match &account.usage {
        Some(providers::AccountUsage::Grouped {
            groups,
            measured_at,
        }) => (Some(measured_at.0 as f64), limits(groups)),
        _ => (None, Vec::new()),
    };
    AccountUsage {
        id: account.account.clone(),
        label: account.label.clone(),
        state,
        until: until.map(millis),
        reason,
        measured_at,
        limits,
    }
}

/// The limits a turn spends, group by group, each group's as the daemon nests them: longest first.
fn limits(groups: &[AllowanceGroup]) -> Vec<PlanLimit> {
    let mut groups: Vec<&AllowanceGroup> = groups
        .iter()
        .filter(|group| !group.gates.gates_nothing())
        .collect();
    let place = |group: &AllowanceGroup| {
        LEADING
            .iter()
            .position(|id| *id == group.id)
            .unwrap_or(LEADING.len())
    };
    groups.sort_by(|left, right| {
        place(left)
            .cmp(&place(right))
            .then_with(|| left.id.cmp(&right.id))
    });
    let whole = groups
        .iter()
        .flat_map(|group| &group.windows)
        .any(|window| matches!(&window.reading.gates, WindowGates::Word(word) if word == "all"));
    groups
        .into_iter()
        .flat_map(|group| {
            group
                .windows
                .iter()
                .filter(|window| !window.reading.gates.gates_nothing())
                .filter(|window| !inside_a_spent_one(group, window))
                .map(|window| limit(group, window))
        })
        .filter(|limit| !whole || limit.models.is_empty() || limit.used > 0.0)
        .collect()
}

fn spent(window: &UsageWindow) -> bool {
    window.reading.utilization >= EMPTY && window.rounded != Some(true)
}

/// A window this one spends into is empty, near or far: what is left of this one cannot be spent either.
fn inside_a_spent_one(group: &AllowanceGroup, window: &UsageWindow) -> bool {
    let mut met: HashSet<&str> = HashSet::new();
    let mut at = window.within.as_deref();
    while let Some(id) = at.filter(|id| met.insert(id)) {
        let Some(holder) = group.windows.iter().find(|holder| holder.id == id) else {
            return false;
        };
        if spent(holder) {
            return true;
        }
        at = holder.within.as_deref();
    }
    false
}

fn limit(group: &AllowanceGroup, window: &UsageWindow) -> PlanLimit {
    let models = match &window.reading.gates {
        WindowGates::Models { models } => models.clone(),
        WindowGates::Word(_) => Vec::new(),
    };
    // A slice of the plan is named by its models; a family, as its provider names it.
    let scope = if window.reading.gates == group.gates {
        group
            .label
            .clone()
            .or_else(|| (!models.is_empty()).then(|| models.join(", ")))
    } else {
        (!models.is_empty()).then(|| titled(&models))
    };
    PlanLimit {
        id: window.id.clone(),
        scope,
        seconds: window.period_seconds,
        used: window.reading.utilization.clamp(0.0, EMPTY),
        spent: spent(window),
        resets_at: window.reading.resets_at.map(millis),
        runs_out_at: window.runs_out_at.map(millis),
        models,
    }
}

/// `["opus", "fable"]` as "Opus, Fable".
fn titled(names: &[String]) -> String {
    let title = |name: &String| {
        let mut letters = name.chars();
        letters
            .next()
            .map(|first| first.to_uppercase().chain(letters).collect::<String>())
            .unwrap_or_default()
    };
    names.iter().map(title).collect::<Vec<_>>().join(", ")
}

/// `providers` as they stand at `at`, epoch milliseconds: what was kept may be hours old, and a window past its reset
/// starts again at nothing. The daemon says the same of its own as each one passes.
fn standing(providers: &[ProviderUsage], at: f64) -> Vec<ProviderUsage> {
    let past = |instant: Option<f64>| instant.is_some_and(|instant| instant <= at);
    let mut providers = providers.to_vec();
    for account in providers.iter_mut().flat_map(|it| &mut it.accounts) {
        for limit in &mut account.limits {
            if past(limit.resets_at) {
                limit.used = 0.0;
                limit.spent = false;
                limit.resets_at = None;
                limit.runs_out_at = None;
            }
        }
        if matches!(
            account.state,
            AccountStanding::Spent | AccountStanding::Waiting
        ) && past(account.until)
        {
            account.state = AccountStanding::Unknown;
            account.until = None;
            account.reason = None;
        }
    }
    providers
}

impl Client {
    /// The app opened `sandbox`: what was kept of its accounts, until its daemon says.
    pub(super) fn usage_for(&self, sandbox: &str) {
        let kept: Vec<ProviderUsage> = self
            .stored(|store| store.get_json(&usage_key(sandbox)))
            .unwrap_or_default();
        if let Ok(mut usage) = self.usage.lock() {
            *usage = Usage {
                sandbox: sandbox.to_owned(),
                providers: standing(&kept, now().0 as f64),
                ..Usage::default()
            };
            self.say_usage(&usage);
        }
    }

    /// `sandbox`'s link said hello: every provider with an account is said again.
    pub(super) fn usage_hello(&self, sandbox: &str) {
        if let Ok(mut usage) = self.usage.lock()
            && usage.sandbox == sandbox
        {
            usage.heard.clear();
            usage.settled = false;
        }
    }

    /// The daemon said what one provider's accounts have left.
    pub(super) fn usage_moved(&self, sandbox: &str, capacity: &ProviderCapacity) {
        self.change_usage(sandbox, |usage| {
            usage.heard.insert(capacity.provider.clone());
            usage
                .providers
                .retain(|provider| provider.id != capacity.provider);
            if !capacity.accounts.is_empty() {
                usage.providers.push(provider_usage(capacity));
                usage
                    .providers
                    .sort_by(|left, right| known(&left.id).cmp(&known(&right.id)));
            }
        });
    }

    /// A heartbeat: what a hello brings has come. A daemon that says nothing of its accounts, one from before it judged
    /// them, leaves what is held.
    pub(super) fn usage_settled(&self, sandbox: &str) {
        self.change_usage(sandbox, |usage| {
            if !usage.settled && !usage.heard.is_empty() {
                usage.settled = true;
                let heard = std::mem::take(&mut usage.heard);
                usage
                    .providers
                    .retain(|provider| heard.contains(&provider.id));
            }
        });
    }

    fn change_usage(&self, sandbox: &str, change: impl FnOnce(&mut Usage)) {
        let Ok(mut usage) = self.usage.lock() else {
            return;
        };
        if usage.sandbox != sandbox {
            return;
        }
        let before = usage.providers.clone();
        change(&mut usage);
        if usage.providers != before {
            self.stored(|store| store.put_json(&usage_key(sandbox), &usage.providers));
            self.say_usage(&usage);
        }
    }

    fn say_usage(&self, usage: &Usage) {
        self.emit(Event::Usage {
            sandbox: usage.sandbox.clone(),
            providers: usage.providers.clone(),
        });
    }

    pub(super) fn forget_usage(&self) {
        if let Ok(mut usage) = self.usage.lock() {
            *usage = Usage::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn window(id: &str, used: f64, more: Value) -> Value {
        let mut window = json!({"id": id, "utilization": used, "gates": "all"});
        window
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        window
    }

    fn limits_of(groups: Value) -> Vec<PlanLimit> {
        limits(&serde_json::from_value::<Vec<AllowanceGroup>>(groups).unwrap())
    }

    fn ids(limits: &[PlanLimit]) -> Vec<&str> {
        limits.iter().map(|limit| limit.id.as_str()).collect()
    }

    fn plan(windows: Value) -> Value {
        json!([{"id": "plan", "gates": "all", "windows": windows}])
    }

    #[test]
    fn a_limit_inside_a_spent_one_and_an_untouched_slice_are_left_out() {
        let session = window("plan:5h", 40.0, json!({"within": "plan:7d"}));
        let slice = |used: f64| {
            window(
                "plan:7d:opus",
                used,
                json!({"within": "plan:7d", "gates": {"models": ["opus"]}}),
            )
        };
        let week = |used: f64, rounded: bool| window("plan:7d", used, json!({"rounded": rounded}));
        let all = limits_of(plan(json!([week(80.0, true), slice(3.0), session])));
        assert_eq!(ids(&all), ["plan:7d", "plan:7d:opus", "plan:5h"]);
        assert_eq!(all[1].scope.as_deref(), Some("Opus"));
        assert_eq!(all[1].models, ["opus"]);
        assert_eq!(all[2].scope, None);
        assert_eq!(
            ids(&limits_of(plan(json!([
                week(80.0, true),
                slice(0.0),
                session
            ])))),
            ["plan:7d", "plan:5h"]
        );
        // Empty, nothing inside it can be spent; at the line of a rounded figure, it may still be.
        assert_eq!(
            ids(&limits_of(plan(json!([
                week(100.0, false),
                slice(3.0),
                session
            ])))),
            ["plan:7d"]
        );
        let line = limits_of(plan(json!([week(100.0, true), session])));
        assert_eq!(ids(&line), ["plan:7d", "plan:5h"]);
        assert!(!line[0].spent);
    }

    #[test]
    fn families_are_listed_in_one_order_and_named_as_the_provider_names_them() {
        let family = |id: &str, label: &str, model: &str| {
            json!({"id": id, "label": label, "gates": {"models": [model]}, "windows": [
                {"id": format!("{id}:7d"), "utilization": 0, "gates": {"models": [model]}, "periodSeconds": 604800}
            ]})
        };
        let limits = limits_of(json!([
            {"id": "surface", "gates": "none", "windows": [{"id": "surface:7d", "utilization": 9, "gates": "none"}]},
            family("3p", "Claude and GPT models", "claude"),
            family("gemini", "Gemini models", "gemini"),
        ]));
        // Nothing meters the whole plan, so an untouched family is still what is left.
        assert_eq!(ids(&limits), ["gemini:7d", "3p:7d"]);
        assert_eq!(limits[0].scope.as_deref(), Some("Gemini models"));
        assert_eq!(limits[0].seconds, Some(604_800));
    }

    #[test]
    fn what_was_kept_starts_again_where_a_reset_has_passed() {
        let limit = |id: &str, resets_at: Option<f64>| PlanLimit {
            id: id.into(),
            scope: None,
            seconds: None,
            used: 100.0,
            spent: true,
            resets_at,
            runs_out_at: Some(5.0),
            models: Vec::new(),
        };
        let kept = [ProviderUsage {
            id: "claude".into(),
            label: "Claude Code".into(),
            next: None,
            accounts: vec![AccountUsage {
                id: "ada".into(),
                label: None,
                state: AccountStanding::Spent,
                until: Some(10.0),
                reason: None,
                measured_at: Some(1.0),
                limits: vec![limit("plan:7d", Some(20.0)), limit("plan:5h", Some(10.0))],
            }],
        }];
        assert_eq!(standing(&kept, 9.0), kept);
        let account = &standing(&kept, 10.0)[0].accounts[0];
        assert_eq!(account.state, AccountStanding::Unknown);
        assert!(account.limits[0].spent);
        assert_eq!(
            (account.limits[1].used, account.limits[1].resets_at),
            (0.0, None)
        );
    }
}
