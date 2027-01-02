//! What the composer's pickers list, read from the open sandbox's daemon: the models by provider with the accounts
//! that pay for them, the runners, the roles, the branches a new conversation can start from, the files `@` finds, and
//! the `/` commands an agent publishes.
//!
//! The web editor is the specification for what each lists and how it is labelled; each reads concurrently, and a part
//! that cannot be read (a provider's catalog, a repository's branches) leaves out only itself. The reads are below,
//! the pure conversions from the wire to the bridge after them.

use super::{Client, lines};
use crate::bridge::{
    AccountChoice, BranchChoice, CommandChoice, LoopChoice, ModelChoice, ModelProvider, Outcome,
    RoleChoice, RunnerChoice, StartPlace,
};
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::capacity::{PLACEMENT, Placed, placement_query};
use crate::wire::commands::{AgentCommand, AgentCommands, COMMANDS, commands_query};
use crate::wire::git::{BRANCHES, CHANGES, GitBranches, GitChanges, GitRepos, REPOS, ROOT};
use crate::wire::providers::{
    ACCOUNTS, Account, AccountList, AccountUsage, ENDPOINT_MODELS, ENDPOINT_PREFIX, EndpointKind,
    EndpointProvider, Model, ModelBadge, Models, NATIVE_PROVIDERS, PROVIDER_MODELS, PROVIDERS,
    ReasoningMode, RunnableProviders, WindowReading,
};
use crate::wire::roles::{ACCESS_PROFILES, AccessProfiles, FilesCeiling, ROLES, Role, RolesList};
use crate::wire::runners::{
    FLEET, FleetAdvice, RUNNERS, Runner, RunnerParity, RunnersList, SessionsPlacement, fleet_query,
};
use crate::wire::search::{FileSearch, QUERY_MAX, QUERY_MIN, SEARCH, SearchResult};
use futures_util::future::join_all;
use std::collections::{HashMap, HashSet};

/// How many files `@` lists.
const FILES_LISTED: u32 = 8;

/// The daemon refused this reader the route (a tier below it): the same answer every time, so read as nothing.
fn forbidden(error: &SessionError) -> bool {
    matches!(
        error,
        SessionError::Http(HttpError::Status { status: 403, .. })
    )
}

impl Client {
    pub(super) async fn models(&self) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let listing = match daemon.get::<RunnableProviders>(PROVIDERS.path).await {
            Ok(listing) => listing,
            Err(error) if forbidden(&error) => RunnableProviders::default(),
            Err(error) => return Err(error),
        };
        // Every native provider's catalog and accounts, and every endpoint's catalog, at once. Accounts are asked of
        // every native: one whose credential the translator holds answers 404, which lists none, as a 403 does.
        let natives = NATIVE_PROVIDERS.iter().map(|&(provider, _)| {
            let daemon = &daemon;
            async move {
                let models = PROVIDER_MODELS.path_with(&[("provider", provider)]);
                let accounts = ACCOUNTS.path_with(&[("provider", provider)]);
                let (models, accounts) = tokio::join!(
                    daemon.get::<Models>(&models),
                    daemon.get::<AccountList>(&accounts)
                );
                (
                    provider.to_owned(),
                    Catalog {
                        models: models.ok(),
                        accounts: accounts.ok(),
                    },
                )
            }
        });
        let endpoints = listing.endpoints.iter().map(|endpoint| {
            let daemon = &daemon;
            async move {
                let id = endpoint
                    .id
                    .strip_prefix(ENDPOINT_PREFIX)
                    .unwrap_or(&endpoint.id);
                let models = daemon
                    .get::<Models>(&ENDPOINT_MODELS.path_with(&[("id", id)]))
                    .await;
                (
                    endpoint.id.clone(),
                    Catalog {
                        models: models.ok(),
                        accounts: None,
                    },
                )
            }
        });
        let (natives, endpoints) = tokio::join!(join_all(natives), join_all(endpoints));
        let catalogs: HashMap<String, Catalog> = natives.into_iter().chain(endpoints).collect();
        Ok(Outcome::Models {
            providers: model_providers(&listing, &catalogs),
        })
    }

    pub(super) async fn placed_on(
        &self,
        provider: &str,
        model: Option<&str>,
    ) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let placed = daemon
            .get::<Placed>(&format!(
                "{}{}",
                PLACEMENT.path,
                placement_query(provider, model)
            ))
            .await?;
        Ok(Outcome::PlacedOn {
            account: placed.account,
        })
    }

    pub(super) async fn runners(&self) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let listed = daemon.get::<RunnersList>(RUNNERS.path).await?;
        Ok(Outcome::Runners {
            runners: listed.runners.iter().map(runner_choice).collect(),
        })
    }

    /// The runners are read first: with none awake there is nowhere else to start, and nothing is measured for it.
    pub(super) async fn start_elsewhere(
        &self,
        provider: &str,
        harness: Option<&str>,
    ) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let listed = daemon.get::<RunnersList>(RUNNERS.path).await?;
        if !listed.runners.iter().any(|runner| runner.online) {
            return Ok(Outcome::StartElsewhere { place: None });
        }
        let advice = daemon
            .get::<FleetAdvice>(&format!("{}{}", FLEET.path, fleet_query(provider, harness)))
            .await?;
        Ok(Outcome::StartElsewhere {
            place: start_place(advice),
        })
    }

    pub(super) async fn roles(&self) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let (roles, profiles) = tokio::join!(
            daemon.get::<RolesList>(ROLES.path),
            daemon.get::<AccessProfiles>(ACCESS_PROFILES.path)
        );
        // Only a maintainer reads the profiles: to anyone else no role is read-only, as the web badges none for them.
        let profiles = profiles.unwrap_or_default();
        Ok(Outcome::Roles {
            roles: role_choices(&roles?, &profiles),
        })
    }

    pub(super) async fn branches(&self) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let (repos, changes) = tokio::join!(
            daemon.get::<GitRepos>(REPOS.path),
            daemon.get::<GitChanges>(CHANGES.path)
        );
        let repos = repos_in_order(&repos?);
        let listings = join_all(repos.iter().map(|repo| {
            let daemon = &daemon;
            async move {
                daemon
                    .get::<GitBranches>(&BRANCHES.path_with(&[("repo", repo)]))
                    .await
                    .ok()
                    .map(|listing| (repo.clone(), listing))
            }
        }))
        .await;
        // Without the changes nothing says each repository's main line: only the branch it is on is left out then.
        let changes = changes.unwrap_or_default();
        let listings: Vec<(String, GitBranches)> = listings.into_iter().flatten().collect();
        Ok(Outcome::Branches {
            branches: branch_choices(&listings, &changes),
            main_line: main_line(&changes),
        })
    }

    pub(super) async fn find_files(&self, query: &str) -> Result<Outcome, SessionError> {
        let query = query.trim();
        let length = query.chars().count();
        if !(QUERY_MIN..=QUERY_MAX).contains(&length) {
            return Ok(Outcome::Files { paths: Vec::new() });
        }
        let daemon = self.open_daemon().await?;
        let search = FileSearch::new(query, FILES_LISTED);
        let found = daemon
            .get::<SearchResult>(&format!("{}{}", SEARCH.path, search.query()))
            .await?;
        Ok(Outcome::Files {
            paths: found.groups.into_iter().map(|group| group.path).collect(),
        })
    }

    pub(super) async fn commands(&self, provider: Option<String>) -> Result<Outcome, SessionError> {
        let daemon = self.open_daemon().await?;
        let published = daemon
            .get::<AgentCommands>(&format!(
                "{}{}",
                COMMANDS.path,
                commands_query(provider.as_deref())
            ))
            .await?;
        Ok(Outcome::Commands {
            commands: command_choices(&published.commands),
        })
    }
}

// Models (web: features/chat/models/ModelPicker.vue, models/providers/providerCatalog.ts).

/// What could be read of one provider.
#[derive(Debug, Clone, Default)]
struct Catalog {
    models: Option<Models>,
    accounts: Option<AccountList>,
}

/// The vendor whose API key an endpoint is, by the card it is `beside` (`key-providers.ts`), a native sign-in's or, for a
/// vendor with none, its own: `(beside, vendor id, vendor name)`.
const KEY_VENDORS: [(&str, &str, &str); 7] = [
    ("claude", "anthropic", "Anthropic"),
    ("codex", "openai", "OpenAI"),
    ("gemini", "gemini", "Gemini"),
    ("grok", "xai", "xAI"),
    ("kimi", "moonshot", "Moonshot"),
    ("deepseek", "deepseek", "DeepSeek"),
    ("mistral", "mistral", "Mistral"),
];

/// The loops by name (`HARNESSES`); `vendor`, the provider's own program, goes by the provider's, or by the one here.
const LOOPS: [(&str, &str); 5] = [
    ("claude-code", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
    ("pi", "Pi"),
    ("muse", "Muse Code"),
];

/// The providers whose own program is one loop of several (`provider-specs.ts` `door`): the sign-in that serves it, and its
/// name.
const OWN_DOORS: [(&str, &str, &str); 2] = [
    ("grok", "grok-build", "Grok Build"),
    ("kimi", "kimi-cli", "Kimi CLI"),
];

/// The effort tiers in their order, weakest first (`EFFORT_TIER_VALUES`).
const EFFORT_TIERS: [&str; 7] = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/// Every native provider in the contract's order, then the endpoints, then the ACP agents, each with what `catalogs`
/// holds of it. Pure.
fn model_providers(
    listing: &RunnableProviders,
    catalogs: &HashMap<String, Catalog>,
) -> Vec<ModelProvider> {
    let empty = Catalog::default();
    let catalog = |id: &str| catalogs.get(id).unwrap_or(&empty);
    let natives = NATIVE_PROVIDERS.iter().map(|(id, label)| {
        let read = catalog(id);
        let mut native = provider(
            id,
            label.to_string(),
            listing.native.iter().any(|native| native == id),
            read,
        );
        native.models = in_lines(native.models);
        native.mark = Some(id.to_string());
        native.ladder = ladder(id);
        native
    });
    // One whose model writes no text runs no chat.
    let writes = |endpoint: &&EndpointProvider| {
        endpoint
            .produces
            .as_ref()
            .is_none_or(|kinds| kinds.iter().any(|kind| kind == "text"))
    };
    let endpoints = listing.endpoints.iter().filter(writes).map(|endpoint| {
        let mut keyed = provider(
            &endpoint.id,
            endpoint_label(listing, &endpoint.id),
            true,
            catalog(&endpoint.id),
        );
        // A vendor's key wears that vendor's mark, and climbs as the sign-in it sits beside; any other endpoint is what it is.
        let vendor = endpoint
            .beside
            .as_deref()
            .filter(|beside| KEY_VENDORS.iter().any(|(card, ..)| card == beside));
        let owner =
            vendor.filter(|beside| NATIVE_PROVIDERS.iter().any(|(native, _)| native == beside));
        keyed.mark = Some(
            match vendor {
                Some(vendor) => vendor,
                None if endpoint.kind == EndpointKind::LocalModel => "cpu",
                None => "server",
            }
            .to_owned(),
        );
        keyed.ladder = owner.and_then(ladder);
        if owner.is_some() {
            keyed.models = in_lines(keyed.models);
        }
        keyed.beside = owner.map(str::to_owned);
        keyed
    });
    let agents = listing.agents.iter().map(|agent| {
        let mut installed = provider(&agent.id, agent.label.clone(), true, &empty);
        installed.mark = Some("sparkles".to_owned());
        installed
    });
    let mut all: Vec<ModelProvider> = natives.chain(endpoints).chain(agents).collect();
    for provider in &mut all {
        let listed = listing.loops.get(&provider.id);
        provider.loops = loops(provider, listed, catalog(&provider.id).accounts.as_ref());
        // The switch is Claude's alone (`thinkingToggle`).
        if provider.id != "claude" {
            for model in &mut provider.models {
                model.thinking = false;
            }
        }
    }
    all
}

/// The loops a provider runs on (`offeredLoops.ts`, `agent-catalog.ts` loopLabel): its default first, under the id every
/// daemon takes for it, then the others this build can name. One with a sign-in of its own is a choice once somebody made it.
fn loops(
    provider: &ModelProvider,
    listed: Option<&Vec<String>>,
    accounts: Option<&AccountList>,
) -> Vec<LoopChoice> {
    let listed = listed.map(Vec::as_slice).unwrap_or_default();
    let own = listed.first().map_or_else(
        || match provider.id.as_str() {
            "codex" => "codex",
            "claude" => "claude-code",
            _ => "vendor",
        },
        String::as_str,
    );
    let own_door = OWN_DOORS.iter().find(|(id, ..)| *id == provider.id);
    let signed_in = |door: &str| {
        accounts.is_none_or(|list| {
            list.accounts
                .iter()
                .any(|account| account.variant.as_deref() == Some(door))
        })
    };
    let choice = |id: &str, name: &str| LoopChoice {
        id: id.to_owned(),
        label: LOOPS
            .iter()
            .find(|(known, _)| *known == name)
            .map(|(_, label)| (*label).to_owned())
            .or_else(|| own_door.map(|(_, _, label)| (*label).to_owned()))
            .unwrap_or_else(|| provider.label.clone()),
        // Codex speaks to its own vendor; Claude Code serves others' models too, which refuse it.
        fast: name == "codex" || (name == "claude-code" && provider.id == "claude"),
    };
    let others = listed.iter().skip(1).filter(|name| {
        if name.as_str() == "vendor" {
            own_door.is_none_or(|(_, door, _)| signed_in(door))
        } else {
            name.as_str() != own && LOOPS.iter().any(|(known, _)| known == name)
        }
    });
    std::iter::once(choice("native", own))
        .chain(others.map(|name| choice(name, name)))
        .collect()
}

/// The tiers a sign-in's models climb where their row names none (`effortScale.ts` floorFor): every native one's to Extra
/// high, Claude's on to Max, the one scale that claims it, and none for providers whose models take only published tiers (Gemini, Kimi).
fn ladder(native: &str) -> Option<Vec<String>> {
    if matches!(native, "gemini" | "kimi") {
        return None;
    }
    let top = if native == "claude" { "max" } else { "xhigh" };
    let low = EFFORT_TIERS
        .iter()
        .position(|tier| *tier == "low")
        .unwrap_or(0);
    let high = EFFORT_TIERS
        .iter()
        .position(|tier| *tier == top)
        .unwrap_or(low);
    Some(
        EFFORT_TIERS[low..=high]
            .iter()
            .map(|tier| (*tier).to_owned())
            .collect(),
    )
}

fn provider(id: &str, label: String, runnable: bool, read: &Catalog) -> ModelProvider {
    ModelProvider {
        id: id.to_owned(),
        label,
        runnable,
        default_model: read
            .models
            .as_ref()
            .map(|models| models.default.clone())
            .filter(|default| !default.is_empty()),
        models: read
            .models
            .as_ref()
            .map(|models| model_choices(&models.models))
            .unwrap_or_default(),
        accounts: read
            .accounts
            .as_ref()
            .map(|list| list.accounts.iter().map(account_choice).collect())
            .unwrap_or_default(),
        mark: None,
        ladder: None,
        beside: None,
        loops: Vec::new(),
    }
}

/// A vendor's models as the web's picker groups them (`modelPickerState.ts` familyGroups): the newest of each line, the
/// strongest line first, then what each has superseded. An endpoint nobody vends lists whatever somebody installed,
/// where a higher number is no newer version of anything, so only a vendor's go through here.
fn in_lines(models: Vec<ModelChoice>) -> Vec<ModelChoice> {
    let mut models = models;
    models.sort_by(|left, right| lines::compare(&left.id, &right.id));
    let mut led: HashSet<String> = HashSet::new();
    let (newest, mut older): (Vec<ModelChoice>, Vec<ModelChoice>) = models
        .into_iter()
        .partition(|model| led.insert(model.family.clone()));
    let line = |family: &str| newest.iter().position(|model| model.family == family);
    older.sort_by_key(|model| line(&model.family));
    let older: Vec<ModelChoice> = older
        .into_iter()
        .map(|model| ModelChoice {
            older: true,
            ..model
        })
        .collect();
    newest.into_iter().chain(older).collect()
}

/// An endpoint's name as the web says it (`providerCatalog.ts` endpointLabel): a vendor's API key under the name it
/// arrived with, the only key beside its sign-in, is "Anthropic API key"; any other goes by its own label.
fn endpoint_label(listing: &RunnableProviders, id: &str) -> String {
    let Some(endpoint) = listing.endpoints.iter().find(|endpoint| endpoint.id == id) else {
        return id.to_owned();
    };
    let vendor = endpoint
        .beside
        .as_deref()
        .and_then(|beside| KEY_VENDORS.iter().find(|(native, ..)| *native == beside));
    if let Some(&(beside, vendor_id, vendor)) = vendor
        && let Some(own) = id.strip_prefix(ENDPOINT_PREFIX)
    {
        let keys = listing
            .endpoints
            .iter()
            .filter(|other| other.beside.as_deref() == Some(beside))
            .count();
        if keys == 1 && named_by_default(own, vendor_id) {
            return format!("{vendor} API key");
        }
    }
    endpoint.label.clone()
}

/// Whether a key's endpoint still has the name it arrived with: the vendor's id, numbered past one taken
/// (`anthropic`, `anthropic-2`).
fn named_by_default(id: &str, vendor: &str) -> bool {
    id == vendor
        || id
            .strip_prefix(vendor)
            .and_then(|rest| rest.strip_prefix('-'))
            .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

/// A catalog's models as the picker lists them: labels two models share told apart, and left out the models that may only
/// write helper jobs (a commit message, a title), since a chat turn on one is refused, and those that are one thinking
/// level of another row, which that row offers as an effort.
fn model_choices(models: &[Model]) -> Vec<ModelChoice> {
    let labels = qualified_labels(models);
    models
        .iter()
        .zip(labels)
        .filter(|(model, _)| model.helper_only.is_none() && model.folded_into.is_none())
        .map(|(model, label)| {
            let badged = |badge: ModelBadge| {
                model
                    .badges
                    .as_ref()
                    .is_some_and(|badges| badges.contains(&badge))
            };
            ModelChoice {
                id: model.id.clone(),
                label,
                family: lines::family_of(&model.id),
                version: lines::release_of(&model.id).version(),
                older: false,
                description: model.description.clone(),
                reasoning: badged(ModelBadge::Reasoning),
                fast: badged(ModelBadge::Fast),
                efforts: efforts(model),
                thinking: model.always_thinks != Some(true),
            }
        })
        .collect()
}

/// The tiers a model takes: those its endpoint's Reasoning field declares, weakest first, else those its catalog
/// publishes. A field that sends no effort (`omit`) declares none, which the bridge cannot tell from "the usual".
fn efforts(model: &Model) -> Vec<String> {
    if let Some(reasoning) = &model.reasoning {
        if reasoning.mode == ReasoningMode::Omit {
            return Vec::new();
        }
        if let Some(allowed) = reasoning
            .allowed_efforts
            .as_ref()
            .filter(|allowed| !allowed.is_empty())
        {
            let mut allowed = allowed.clone();
            let rank = |tier: &String| {
                EFFORT_TIERS
                    .iter()
                    .position(|known| known == tier)
                    .unwrap_or(EFFORT_TIERS.len())
            };
            allowed.sort_by_key(rank);
            return allowed;
        }
    }
    model.efforts.clone().unwrap_or_default()
}

/// Each model's label, with labels several models share told apart as the web does (`qualifyCollidingLabels`): the
/// one model whose id the label says in full keeps it, the others read as their own id humanized, and a label still
/// shared after that gets its id in brackets.
fn qualified_labels(models: &[Model]) -> Vec<String> {
    let counts = |labels: &mut dyn Iterator<Item = &str>| {
        let mut count: HashMap<String, usize> = HashMap::new();
        for label in labels {
            *count.entry(label.to_owned()).or_default() += 1;
        }
        count
    };
    let shared = counts(&mut models.iter().map(|model| model.label.as_str()));
    let mut covering: HashMap<&str, usize> = HashMap::new();
    for model in models {
        if shared[&model.label] > 1 && label_covers_id(&model.label, &model.id) {
            *covering.entry(model.label.as_str()).or_default() += 1;
        }
    }
    let renamed: Vec<String> = models
        .iter()
        .map(|model| {
            let keeps = shared[&model.label] < 2
                || (covering.get(model.label.as_str()) == Some(&1)
                    && label_covers_id(&model.label, &model.id));
            if keeps {
                model.label.clone()
            } else {
                humanize_model_id(&model.id)
            }
        })
        .collect();
    let after = counts(&mut renamed.iter().map(String::as_str));
    renamed
        .iter()
        .zip(models)
        .map(|(label, model)| {
            if after[label] > 1 {
                format!("{} ({})", model.label, model.id)
            } else {
                label.clone()
            }
        })
        .collect()
}

fn label_words(label: &str) -> HashSet<String> {
    label
        .to_lowercase()
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | '[' | ']' | ','))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Whether a label says everything its id does: every word of the humanized id is one of the label's.
fn label_covers_id(label: &str, id: &str) -> bool {
    let words = label_words(label);
    label_words(&humanize_model_id(id)).is_subset(&words)
}

/// A model id as it reads where no catalog names it (`model-label.ts`): `claude-opus-5-5` → "Claude Opus 5.5",
/// `gpt-5-codex` → "GPT 5 Codex", a release stamp dropped.
pub(crate) fn humanize_model_id(id: &str) -> String {
    let id = strip_date_stamp(id);
    let mut words: Vec<String> = Vec::new();
    let mut previous_version = false;
    for token in id.split('-') {
        let version = (1..=2).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_digit());
        if version && previous_version {
            if let Some(last) = words.last_mut() {
                last.push('.');
                last.push_str(token);
            }
        } else if !token.is_empty() {
            words.push(titled(token));
        }
        previous_version = version;
    }
    words.join(" ")
}

/// Drops a trailing release stamp, `-20251001` or `-2025-10-01`.
fn strip_date_stamp(id: &str) -> &str {
    let stamp = |tail: &[u8]| {
        let digits = |range: std::ops::Range<usize>| tail[range].iter().all(u8::is_ascii_digit);
        match tail.len() {
            8 => digits(0..8),
            10 => {
                digits(0..4) && tail[4] == b'-' && digits(5..7) && tail[7] == b'-' && digits(8..10)
            }
            _ => false,
        }
    };
    let bytes = id.as_bytes();
    for length in [8, 10] {
        // A `-` byte is never inside a multi-byte character, so both cuts fall on character boundaries.
        if let Some(dash) = bytes.len().checked_sub(length + 1)
            && bytes[dash] == b'-'
            && stamp(&bytes[dash + 1..])
        {
            return &id[..dash];
        }
    }
    id
}

fn titled(token: &str) -> String {
    if matches!(token.to_lowercase().as_str(), "gpt" | "oss" | "api") {
        return token.to_uppercase();
    }
    let mut chars = token.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// An account with how full its plan is: its fullest pool that gates any model (`pool-gates.ts` bindingWindow with no
/// model), as 0 to 1, and when that pool opens again.
fn account_choice(account: &Account) -> AccountChoice {
    let binding = account.usage.as_ref().map(binding_window);
    AccountChoice {
        id: account.id.clone(),
        label: account.label.clone(),
        email: account.email.clone(),
        // A reading with no pool that binds reads as empty, as the web's ring does.
        used: binding.map(|window| {
            window.map_or(0.0, |window| (window.utilization / 100.0).clamp(0.0, 1.0))
        }),
        resets_at: binding
            .flatten()
            .and_then(|window| window.resets_at)
            .map(|at| at.millis().0 as f64),
        needs_sign_in: account.needs_reauth == Some(true),
    }
}

/// The fullest pool that gates any model, the first of them on a tie.
fn binding_window(usage: &AccountUsage) -> Option<&WindowReading> {
    usage
        .windows()
        .filter(|window| !window.gates.gates_nothing())
        .fold(None, |worst: Option<&WindowReading>, window| match worst {
            Some(worst) if window.utilization <= worst.utilization => Some(worst),
            _ => Some(window),
        })
}

// Runners (web: features/chat/panel/ChatPlacementMenu.vue).

/// A runner as the placement menu lists it: its name (`runnerTitle`) and its line under that.
/// Where the sandbox would start a new conversation instead of here, unless its owner turned that off.
fn start_place(advice: FleetAdvice) -> Option<StartPlace> {
    let by_itself = match advice.mode {
        SessionsPlacement::Suggest => false,
        SessionsPlacement::Auto => true,
        _ => return None,
    };
    advice.suggestion.map(|place| StartPlace {
        runner: place.runner,
        name: place.name,
        by_itself,
    })
}

fn runner_choice(runner: &Runner) -> RunnerChoice {
    let label = runner
        .label
        .as_deref()
        .filter(|label| !label.trim().is_empty())
        .unwrap_or(&runner.id)
        .to_owned();
    let detail = if !runner.online {
        "Offline — wake that machine to use it".to_owned()
    } else {
        let load = match &runner.facts {
            Some(facts) => format!("{} cores · load {:.2}", facts.cpus, facts.load),
            None => "Ready".to_owned(),
        };
        if runner.parity == RunnerParity::Outdated {
            format!("{load} · older build than this sandbox")
        } else {
            load
        }
    };
    RunnerChoice {
        id: runner.id.clone(),
        label,
        online: runner.online,
        detail: Some(detail),
    }
}

// Roles (web: features/chat/roles/ChatRoleMenu.vue, models/sandbox/roles/roleBounds.ts).

/// The sandbox's own roles, by name, each read-only where the access profiles holding it leave its turns only reading
/// files and no shell (the contract's `roleBounds`). Pure.
fn role_choices(listed: &RolesList, profiles: &AccessProfiles) -> Vec<RoleChoice> {
    listed
        .roles
        .iter()
        .map(|role| RoleChoice {
            id: role.id.clone(),
            label: role_label(role),
            accounts: role.capabilities.clone(),
            read_only: read_only(&role.id, profiles),
        })
        .collect()
}

fn role_label(role: &Role) -> String {
    role.label
        .as_deref()
        .filter(|label| !label.trim().is_empty())
        .unwrap_or(&role.id)
        .to_owned()
}

/// The ceilings of every profile holding the role, met: files at the lowest any of them allows, and no shell where any
/// takes it away. Read-only is exactly `read` and no shell.
fn read_only(role: &str, profiles: &AccessProfiles) -> bool {
    let holding = profiles.profiles.iter().filter(|profile| {
        profile
            .roles
            .as_ref()
            .is_some_and(|roles| roles.iter().any(|held| held == role))
    });
    let mut files: Option<&FilesCeiling> = None;
    let mut no_shell = false;
    for tools in holding.filter_map(|profile| profile.tools.as_ref()) {
        if let Some(ceiling) = &tools.files
            && files.is_none_or(|lowest| ceiling.rank() < lowest.rank())
        {
            files = Some(ceiling);
        }
        no_shell |= tools.shell == Some(false);
    }
    no_shell && files == Some(&FilesCeiling::Read)
}

// Branches (web: parts/workspace/scope/useBranchChoices.ts, scopeChoices.ts `branchChoices`).

/// The one remote whose branches the daemon takes by their short name.
const STARTABLE_REMOTE: &str = "origin";
/// Every conversation's own branch, listed as its copy rather than here.
const AGENT_BRANCH_PREFIX: &str = "agent/";

/// The workspace's own repository first, then the nested ones.
fn repos_in_order(listed: &GitRepos) -> Vec<String> {
    std::iter::once(ROOT.to_owned())
        .chain(listed.repos.iter().filter(|repo| *repo != ROOT).cloned())
        .collect()
}

/// Every repository's branches, newest first: its local branches and the ones only `origin` has, leaving out the
/// branch it is on, its main line, `HEAD` and the conversations' own `agent/*` branches. Pure.
fn branch_choices(listings: &[(String, GitBranches)], changes: &GitChanges) -> Vec<BranchChoice> {
    // Each with its tip's instant and its repository's place in the list, to sort by.
    let mut choices: Vec<(i64, usize, BranchChoice)> = Vec::new();
    for (place, (repo, listing)) in listings.iter().enumerate() {
        let main = changes
            .repos
            .iter()
            .find(|row| &row.repo == repo)
            .and_then(|row| row.main_branch.as_deref());
        let current = listing
            .branches
            .iter()
            .find(|branch| branch.current)
            .map(|branch| branch.name.as_str());
        let offered = |name: &str| {
            !name.starts_with(AGENT_BRANCH_PREFIX)
                && Some(name) != current
                && Some(name) != main
                && name != "HEAD"
        };
        let locals: HashSet<&str> = listing
            .branches
            .iter()
            .map(|branch| branch.name.as_str())
            .collect();
        let local = listing
            .branches
            .iter()
            .filter(|branch| offered(&branch.name))
            .map(|branch| (branch.name.as_str(), branch.at.0));
        // A branch only a remote has is offered from `origin` alone: the daemon makes the local one from its tip.
        let remote_only = listing
            .remotes
            .iter()
            .filter(|seen| {
                seen.remote == STARTABLE_REMOTE
                    && offered(&seen.branch)
                    && !locals.contains(seen.branch.as_str())
            })
            .map(|seen| (seen.branch.as_str(), seen.at.0));
        let mut chosen: HashSet<&str> = HashSet::new();
        for (name, at) in local.chain(remote_only) {
            if chosen.insert(name) {
                let choice = BranchChoice {
                    repo: repo.clone(),
                    branch: name.to_owned(),
                    at: Some(at as f64),
                };
                choices.push((at, place, choice));
            }
        }
    }
    // Newest first; a tie by the repository's place, then by name.
    choices.sort_by(|(at, place, choice), (other_at, other_place, other)| {
        other_at
            .cmp(at)
            .then(place.cmp(other_place))
            .then_with(|| choice.branch.cmp(&other.branch))
    });
    choices.into_iter().map(|(.., choice)| choice).collect()
}

/// The workspace's own repository's main line, else the first one's, else the branch it is on (`composerStartFrom.ts`).
fn main_line(changes: &GitChanges) -> Option<String> {
    let row = changes
        .repos
        .iter()
        .find(|row| row.repo == ROOT)
        .or_else(|| changes.repos.first())?;
    row.main_branch.clone().or_else(|| row.branch.clone())
}

// Commands (web: models/conversations/commands/slashCommands.ts).

/// Claude Code built-ins that mean something only in its own terminal, or are its server's plumbing.
const TERMINAL_ONLY: [&str; 4] = ["color", "focus", "heapdump", "workflow-launch-exec"];

/// The commands the editor answers itself, aliases included (`LOCAL_COMMANDS`): the agent's own of these names give
/// way to them, since a chat's model, title and usage are the editor's to show and change.
const LOCAL_NAMES: [&str; 17] = [
    "help", "usage", "cost", "stats", "context", "model", "effort", "status", "todos", "clear",
    "new", "reset", "rename", "copy", "stop", "config", "settings",
];

/// The agent's commands the web offers (`slashRows`): one somebody wrote (`builtin: false`) whatever it is called;
/// otherwise none named as one the editor answers itself, nor a built-in that means something only in its terminal
/// or is plumbing (`__…`). Pure.
fn command_choices(commands: &[AgentCommand]) -> Vec<CommandChoice> {
    commands
        .iter()
        .filter(|command| {
            command.builtin == Some(false)
                || (!LOCAL_NAMES.contains(&command.name.as_str())
                    && (command.builtin != Some(true)
                        || !(TERMINAL_ONLY.contains(&command.name.as_str())
                            || command.name.starts_with("__"))))
        })
        .map(|command| CommandChoice {
            name: command.name.clone(),
            description: Some(command.description.clone()).filter(|text| !text.is_empty()),
            hint: command.hint.clone().filter(|hint| !hint.is_empty()),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::de::DeserializeOwned;
    use serde_json::json;

    /// One sample from `src/wire/samples/`, by its schema and label.
    fn sample<T: DeserializeOwned>(file: &str, schema: &str, label: &str) -> T {
        let samples: serde_json::Value = serde_json::from_str(file).unwrap();
        serde_json::from_value(samples[schema][label].clone()).unwrap()
    }

    const PROVIDERS_JSON: &str = include_str!("../wire/samples/providers.json");
    const GIT_JSON: &str = include_str!("../wire/samples/git.json");

    fn listing() -> RunnableProviders {
        sample(
            PROVIDERS_JSON,
            "RunnableProvidersSchema",
            "two sign-ins, a key, a local model and an agent",
        )
    }

    fn model(id: &str, label: &str) -> Model {
        serde_json::from_value(json!({ "id": id, "label": label })).unwrap()
    }

    #[test]
    fn says_which_loops_run_a_provider_and_which_switches_its_models_have() {
        let looped = |loops: serde_json::Value, account: Option<&str>| {
            let listing: RunnableProviders = serde_json::from_value(json!({
                "native": ["claude", "codex", "grok"], "agents": [{ "id": "goose", "label": "Goose" }],
                "endpoints": [], "loops": loops,
            }))
            .unwrap();
            let models = Models {
                models: vec![
                    serde_json::from_value(
                        json!({ "id": "claude-opus-5-6", "label": "Opus", "alwaysThinks": true }),
                    )
                    .unwrap(),
                    model("claude-haiku-4-5", "Haiku"),
                ],
                default: String::new(),
            };
            let accounts = AccountList {
                accounts: vec![
                    serde_json::from_value(
                        json!({ "id": "a", "label": "A", "connectedAt": 1, "variant": account }),
                    )
                    .unwrap(),
                ],
            };
            let read = |accounts| Catalog {
                models: Some(models.clone()),
                accounts,
            };
            let catalogs = HashMap::from([
                ("claude".to_owned(), read(None)),
                ("codex".to_owned(), read(None)),
                ("grok".to_owned(), read(Some(accounts))),
            ]);
            model_providers(&listing, &catalogs)
        };
        let said = |provider: &ModelProvider| {
            let loops = provider.loops.iter();
            loops
                .map(|one| format!("{}|{}|{}", one.id, one.label, one.fast))
                .collect::<Vec<_>>()
        };
        let all = json!({
            "claude": ["claude-code"], "codex": ["codex", "claude-code", "from-later"],
            "grok": ["opencode", "claude-code", "vendor"], "goose": ["vendor"],
        });
        let providers = looped(all.clone(), Some("grok-build"));
        assert_eq!(said(&providers[0]), ["native|Claude Code|true"]);
        assert_eq!(
            said(&providers[1]),
            ["native|Codex|true", "claude-code|Claude Code|false"]
        );
        assert_eq!(
            said(&providers[2]),
            [
                "native|OpenCode|false",
                "claude-code|Claude Code|false",
                "vendor|Grok Build|false"
            ]
        );
        assert_eq!(said(providers.last().unwrap()), ["native|Goose|false"]);
        // Nobody signed in to Grok's own program: picking it would only come back to the other.
        assert_eq!(looped(all, None)[2].loops.len(), 2);
        // A daemon that lists none runs each on its own.
        assert_eq!(said(&looped(json!({}), None)[1]), ["native|Codex|true"]);
        // Thinking is Claude's switch, and none on a model that always thinks.
        let thinks = |at: usize| {
            providers[at]
                .models
                .iter()
                .map(|model| model.thinking)
                .collect::<Vec<_>>()
        };
        assert_eq!(thinks(0), [false, true]);
        assert_eq!(thinks(1), [false, false]);
    }

    #[test]
    fn lists_every_native_provider_then_the_endpoints_then_the_agents() {
        let mut catalogs = HashMap::new();
        catalogs.insert(
            "claude".to_owned(),
            Catalog {
                models: Some(sample(PROVIDERS_JSON, "ModelsSchema", "claude's catalog")),
                accounts: Some(sample(
                    PROVIDERS_JSON,
                    "OauthAccountListSchema",
                    "two accounts, one spent",
                )),
            },
        );
        catalogs.insert(
            "endpoint/qwen-local".to_owned(),
            Catalog {
                models: Some(sample(
                    PROVIDERS_JSON,
                    "ModelsSchema",
                    "a local model's endpoint",
                )),
                accounts: None,
            },
        );
        let providers = model_providers(&listing(), &catalogs);
        let named: Vec<(&str, &str, bool)> = providers
            .iter()
            .map(|provider| {
                (
                    provider.id.as_str(),
                    provider.label.as_str(),
                    provider.runnable,
                )
            })
            .collect();
        assert_eq!(
            named,
            [
                ("claude", "Claude Code", true),
                ("codex", "Codex", false),
                ("grok", "Grok", true),
                ("kimi", "Kimi Code", false),
                ("gemini", "Google", false),
                ("cursor", "Cursor", false),
                ("devin", "Devin", false),
                ("meta", "Meta", false),
                ("zai", "Z.ai", false),
                ("endpoint/anthropic", "Anthropic API key", true),
                ("endpoint/qwen-local", "Qwen 3 32B", true),
                ("goose", "Goose", true),
            ]
        );
        let claude = &providers[0];
        assert_eq!(claude.default_model.as_deref(), Some("claude-opus-5-5"));
        // The helper-only model is left out: a chat turn on it is refused.
        let models: Vec<&str> = claude
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect();
        assert_eq!(models, ["claude-opus-5-5", "claude-sonnet-5"]);
        assert!(claude.models[1].reasoning && claude.models[1].fast);
        assert!(claude.models[0].reasoning && !claude.models[0].fast);
        assert_eq!(claude.accounts.len(), 2);
        // A provider nothing could be read of is listed all the same, empty.
        let codex = &providers[1];
        assert!(
            codex.models.is_empty() && codex.accounts.is_empty() && codex.default_model.is_none()
        );
        // What each model press wears, and how many rungs its ladder has where a model's row names none.
        let worn: Vec<(&str, Option<&str>, usize)> = providers
            .iter()
            .map(|provider| {
                (
                    provider.id.as_str(),
                    provider.mark.as_deref(),
                    provider.ladder.as_ref().map_or(0, Vec::len),
                )
            })
            .collect();
        assert_eq!(worn[0], ("claude", Some("claude"), 5));
        assert_eq!(worn[1], ("codex", Some("codex"), 4));
        assert_eq!(worn[3], ("kimi", Some("kimi"), 0));
        assert_eq!(worn[4], ("gemini", Some("gemini"), 0));
        assert_eq!(
            worn[9..],
            [
                ("endpoint/anthropic", Some("claude"), 5),
                ("endpoint/qwen-local", Some("cpu"), 0),
                ("goose", Some("sparkles"), 0),
            ]
        );
        assert_eq!(
            providers[0].ladder.as_deref().unwrap(),
            ["low", "medium", "high", "xhigh", "max"]
        );
        // Two models under one label: the one whose id it covers keeps it, the other reads as its id.
        let local = &providers[10];
        let labels: Vec<(&str, &Vec<String>)> = local
            .models
            .iter()
            .map(|model| (model.label.as_str(), &model.efforts))
            .collect();
        assert_eq!(
            labels,
            [
                ("Qwen3 32B", &vec!["low".to_owned(), "high".to_owned()]),
                ("Qwen3 32b Nothink", &Vec::new()),
            ]
        );
    }

    #[test]
    fn lists_a_vendors_newest_first_and_one_row_for_every_level_of_it() {
        let mut models = vec![
            model("claude-sonnet-5-6", "Claude Sonnet 5.6"),
            model("claude-opus-5-6", "Claude Opus 5.6"),
            model("claude-opus-5-5", "Claude Opus 5.5"),
            model("claude-haiku-5-5", "Claude Haiku 5.5"),
            model("claude-opus-5", "Claude Opus 5"),
            model("claude-sonnet-5", "Claude Sonnet 5"),
        ];
        models.push(Model {
            folded_into: Some("claude-opus-5-6".into()),
            ..model("claude-opus-5-6-high", "Claude Opus 5.6 (High)")
        });
        let read = |models: &[Model]| Catalog {
            models: Some(Models {
                models: models.to_vec(),
                default: "claude-sonnet-5-6".into(),
            }),
            accounts: None,
        };
        let catalogs = HashMap::from([
            ("claude".to_owned(), read(&models)),
            ("endpoint/anthropic".to_owned(), read(&models)),
            ("endpoint/qwen-local".to_owned(), read(&models)),
        ]);
        let providers = model_providers(&listing(), &catalogs);
        let rows = |at: usize| -> Vec<(&str, bool)> {
            providers[at]
                .models
                .iter()
                .map(|model| (model.id.as_str(), model.older))
                .collect()
        };
        let newest = [
            ("claude-opus-5-6", false),
            ("claude-sonnet-5-6", false),
            ("claude-haiku-5-5", false),
            ("claude-opus-5-5", true),
            ("claude-opus-5", true),
            ("claude-sonnet-5", true),
        ];
        assert_eq!(rows(0), newest);
        assert_eq!(rows(9), newest);
        assert_eq!(providers[9].beside.as_deref(), Some("claude"));
        assert_eq!(
            (
                providers[0].models[0].family.as_str(),
                providers[0].models[0].version.as_str()
            ),
            ("claude-opus", "5.6")
        );
        // What the sandbox runs itself is listed as it was installed.
        assert_eq!(providers[10].beside, None);
        assert_eq!(
            rows(10)[..3],
            [
                ("claude-sonnet-5-6", false),
                ("claude-opus-5-6", false),
                ("claude-opus-5-5", false),
            ]
        );
    }

    #[test]
    fn names_a_key_by_its_vendor_only_while_it_is_the_one_beside_its_sign_in() {
        let mut listing = listing();
        assert_eq!(
            endpoint_label(&listing, "endpoint/anthropic"),
            "Anthropic API key"
        );
        listing.endpoints[0].id = "endpoint/anthropic-2".into();
        assert_eq!(
            endpoint_label(&listing, "endpoint/anthropic-2"),
            "Anthropic API key"
        );
        // Renamed by its owner: their name.
        listing.endpoints[0].id = "endpoint/work-key".into();
        listing.endpoints[0].label = "Work key".into();
        assert_eq!(endpoint_label(&listing, "endpoint/work-key"), "Work key");
        // A second key beside Claude: each by its own name.
        listing.endpoints[0].id = "endpoint/anthropic".into();
        listing.endpoints[0].label = "anthropic".into();
        listing.endpoints[1].beside = Some("claude".into());
        assert_eq!(endpoint_label(&listing, "endpoint/anthropic"), "anthropic");
        assert!(!named_by_default("anthropic-", "anthropic"));
        assert!(!named_by_default("anthropicx", "anthropic"));
    }

    #[test]
    fn lists_a_vendors_own_key_under_its_mark_and_no_endpoint_that_writes_no_text() {
        let endpoint = |id: &str, more: serde_json::Value| {
            let mut one = json!({ "id": id, "label": id.trim_start_matches("endpoint/"), "kind": "endpoint" });
            one.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            one
        };
        let listing: RunnableProviders = serde_json::from_value(json!({
            "native": [], "agents": [], "loops": {},
            "endpoints": [
                endpoint("endpoint/deepseek", json!({ "beside": "deepseek" })),
                endpoint("endpoint/judge", json!({ "produces": ["decisions"] })),
                endpoint("endpoint/both", json!({ "produces": ["decisions", "text"] })),
            ],
        }))
        .unwrap();
        let keyed: Vec<_> = model_providers(&listing, &HashMap::new())
            .into_iter()
            .skip(NATIVE_PROVIDERS.len())
            .map(|one| (one.id, one.label, one.mark, one.ladder, one.beside))
            .collect();
        let mark = |mark: &str| Some(mark.to_owned());
        assert_eq!(
            keyed,
            [
                (
                    "endpoint/deepseek".to_owned(),
                    "DeepSeek API key".to_owned(),
                    mark("deepseek"),
                    None,
                    None
                ),
                (
                    "endpoint/both".to_owned(),
                    "both".to_owned(),
                    mark("server"),
                    None,
                    None
                ),
            ]
        );
    }

    #[test]
    fn tells_apart_models_that_share_a_label() {
        let models = [
            model("auto", "Auto"),
            model("auto-smart", "Auto"),
            model("gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"),
            model("gemini-4-hydrogen-tiered-high", "Gemini 4 Hydrogen (High)"),
            model("x-1", "Same"),
            model("x-1", "Same"),
        ];
        assert_eq!(
            qualified_labels(&models),
            [
                "Auto",
                "Auto Smart",
                "Gemini 4 Hydrogen (High)",
                "Gemini 4 Hydrogen Tiered High",
                "Same (x-1)",
                "Same (x-1)",
            ]
        );
    }

    #[test]
    fn humanizes_a_model_id_as_the_contract_does() {
        assert_eq!(humanize_model_id("claude-opus-5-5"), "Claude Opus 5.5");
        assert_eq!(humanize_model_id("gpt-5-codex"), "GPT 5 Codex");
        assert_eq!(
            humanize_model_id("claude-sonnet-4-5-20250929"),
            "Claude Sonnet 4.5"
        );
        assert_eq!(
            humanize_model_id("gemini-2-5-flash-2025-10-01"),
            "Gemini 2.5 Flash"
        );
        assert_eq!(humanize_model_id("qwen3-235b-a22b"), "Qwen3 235b A22b");
        assert_eq!(humanize_model_id("o-1-2-3"), "O 1.2.3");
    }

    #[test]
    fn says_how_full_the_fullest_binding_pool_is() {
        let list: AccountList = sample(
            PROVIDERS_JSON,
            "OauthAccountListSchema",
            "two accounts, one spent",
        );
        let ada = account_choice(&list.accounts[0]);
        // The weekly pool at 71.5%, not the 100% one nothing spends; its reset in milliseconds.
        assert_eq!(ada.used, Some(0.715));
        assert_eq!(ada.resets_at, Some(1_766_200_000_000.0));
        assert_eq!(ada.email.as_deref(), Some("ada@example.com"));
        assert!(!ada.needs_sign_in);
        let team = account_choice(&list.accounts[1]);
        assert_eq!(team.used, Some(1.0));
        assert!(team.needs_sign_in);
        let unread: AccountList = sample(
            PROVIDERS_JSON,
            "OauthAccountListSchema",
            "a provider that publishes no limits",
        );
        let cursor = account_choice(&unread.accounts[0]);
        assert_eq!((cursor.used, cursor.resets_at), (None, None));
        // A reading whose every pool binds nothing reads as empty, with no reset to name.
        let mut idle = list.accounts[0].clone();
        let Some(AccountUsage::Grouped { groups, .. }) = &mut idle.usage else {
            panic!("expected grouped allowances");
        };
        groups.retain(|group| group.gates.gates_nothing());
        assert_eq!(account_choice(&idle).used, Some(0.0));
        assert_eq!(account_choice(&idle).resets_at, None);
    }

    #[test]
    fn reads_flat_allowances_from_an_older_sandbox() {
        let account: Account = serde_json::from_value(serde_json::json!({
            "id": "claude-ada",
            "label": "Ada",
            "connectedAt": 1765000000000_i64,
            "usage": {
                "measuredAt": 1765700000000_i64,
                "windows": [
                    { "kind": "five_hour", "utilization": 42, "resetsAt": 1765710000, "gates": "all" },
                    { "kind": "seven_day_opus", "utilization": 100, "gates": "none" }
                ]
            }
        }))
        .unwrap();
        let choice = account_choice(&account);
        assert_eq!(choice.used, Some(0.42));
        assert_eq!(choice.resets_at, Some(1_765_710_000_000.0));
    }

    #[test]
    fn a_new_conversation_starts_elsewhere_as_the_owner_set_it() {
        let busy: FleetAdvice = sample(
            include_str!("../wire/samples/runners.json"),
            "FleetAdviceSchema",
            "another machine has room",
        );
        let with = |mode: SessionsPlacement| {
            start_place(FleetAdvice {
                mode,
                ..busy.clone()
            })
        };
        let place = with(SessionsPlacement::Suggest).unwrap();
        assert_eq!(
            (place.runner.as_str(), place.name.as_str()),
            ("rog", "Gaming PC")
        );
        assert!(!place.by_itself);
        assert!(with(SessionsPlacement::Auto).unwrap().by_itself);
        assert_eq!(with(SessionsPlacement::Off), None);
        let calm = FleetAdvice {
            suggestion: None,
            ..busy.clone()
        };
        assert_eq!(start_place(calm), None);
    }

    #[test]
    fn names_a_runner_and_says_how_it_stands() {
        let list: RunnersList = sample(
            include_str!("../wire/samples/runners.json"),
            "RunnersListSchema",
            "one ready, one outdated, one asleep",
        );
        let choices: Vec<(String, bool, String)> = list
            .runners
            .iter()
            .map(runner_choice)
            .map(|choice| (choice.label, choice.online, choice.detail.unwrap()))
            .collect();
        assert_eq!(
            choices,
            [
                ("Gaming PC".into(), true, "16 cores · load 1.38".into()),
                (
                    "z440".into(),
                    true,
                    "24 cores · load 0.50 · older build than this sandbox".into()
                ),
                (
                    "omen".into(),
                    false,
                    "Offline — wake that machine to use it".into()
                ),
            ]
        );
        let mut bare = list.runners[0].clone();
        bare.facts = None;
        assert_eq!(runner_choice(&bare).detail.as_deref(), Some("Ready"));
    }

    #[test]
    fn marks_a_role_read_only_from_the_profiles_holding_it() {
        let file = include_str!("../wire/samples/roles.json");
        let listed: RolesList = sample(
            file,
            "RolesListSchema",
            "a writer, a reviewer and a card with no label",
        );
        let profiles: AccessProfiles = sample(
            file,
            "AccessProfilesListSchema",
            "a read-only profile and a writer's",
        );
        let roles = role_choices(&listed, &profiles);
        let seen: Vec<(&str, &str, bool)> = roles
            .iter()
            .map(|role| (role.id.as_str(), role.label.as_str(), role.read_only))
            .collect();
        // The reviewer is held by a read-only profile and a writer's: met, it reads and runs no shell.
        assert_eq!(
            seen,
            [
                ("social", "Ada · Social", false),
                ("reviewer", "Reviewer", true),
                ("ops-bot", "ops-bot", false),
            ]
        );
        assert_eq!(roles[0].accounts, ["x-company", "reddit-work"]);
        // Without the profiles (a reader below a maintainer), nothing reads as read-only.
        assert!(
            role_choices(&listed, &AccessProfiles::default())
                .iter()
                .all(|role| !role.read_only)
        );
        // A holder that takes files away entirely is more than read-only.
        let mut none = profiles.clone();
        none.profiles[1].tools.as_mut().unwrap().files = Some(FilesCeiling::Nothing);
        assert!(!read_only("reviewer", &none));
    }

    #[test]
    fn lists_branches_newest_first_without_main_lines_or_agents_copies() {
        let root: GitBranches = sample(GIT_JSON, "GitBranchesSchema", "the workspace's own");
        let nested: GitBranches = sample(
            GIT_JSON,
            "GitBranchesSchema",
            "a repository on a branch of its own",
        );
        let changes: GitChanges = sample(
            GIT_JSON,
            "GitChangesSchema",
            "two repositories, one with changes",
        );
        let listings = [("root".to_owned(), root), ("intentic".to_owned(), nested)];
        let owned = branch_choices(&listings, &changes);
        let choices: Vec<(&str, &str, f64)> = owned
            .iter()
            .map(|choice| {
                (
                    choice.repo.as_str(),
                    choice.branch.as_str(),
                    choice.at.unwrap(),
                )
            })
            .collect();
        // Left out: each one's main line (root's main, intentic's develop) and the branch it is on (intentic's
        // hotfix), agent/*, origin's HEAD, and a branch only another remote has.
        assert_eq!(
            choices,
            [
                ("root", "release-2", 1_765_680_000_000.0),
                ("root", "feature/soft-deletes", 1_765_650_000_000.0),
            ]
        );
        // Without the changes nothing names a main line: intentic's develop is offered then.
        let unread = branch_choices(&listings, &GitChanges::default());
        assert!(unread.iter().any(|choice| choice.branch == "develop"));
        assert_eq!(main_line(&changes).as_deref(), Some("main"));
        assert_eq!(main_line(&GitChanges::default()), None);
        let repos = repos_in_order(&GitRepos {
            repos: vec!["intentic".into(), "root".into()],
        });
        assert_eq!(repos, ["root", "intentic"]);
    }

    #[test]
    fn offers_the_commands_the_web_does() {
        let published: AgentCommands = sample(
            include_str!("../wire/samples/commands.json"),
            "AgentCommandsSchema",
            "claude's, some for the terminal only",
        );
        let offered = command_choices(&published.commands);
        let names: Vec<&str> = offered
            .iter()
            .map(|command| command.name.as_str())
            .collect();
        // `color` and `__probe` are Claude Code's own and mean nothing here, and its `model` gives way to the
        // editor's own `/model`; the `focus` somebody wrote stays.
        assert_eq!(names, ["review", "focus", "deploy"]);
        assert_eq!(offered[2].hint.as_deref(), Some("<env>"));
        assert_eq!(
            offered[2].description.as_deref(),
            Some("Deploy the preview")
        );
        // The web's own `/plan` is gone, so an agent's stays the agent's.
        let plan = AgentCommand {
            name: "plan".to_owned(),
            ..published.commands[0].clone()
        };
        assert_eq!(command_choices(&[plan]).len(), 1);
    }
}
