//! Area 3 on the daemon: what the composer's pickers read (models, accounts, runners, roles, branches, files,
//! commands), and the unsent words the sandbox holds.

use crate::contract::{Samples, assert_daemon_route, lock};
use intentic_mobile::wire::capacity::{self, Placed};
use intentic_mobile::wire::commands::{self, AgentCommands};
use intentic_mobile::wire::drafts::{self, ComposerDrafts, DraftClear, DraftWrite, DraftWritten};
use intentic_mobile::wire::git::{self, GitBranches, GitChanges, GitRepos};
use intentic_mobile::wire::providers::{
    self, AccountList, EndpointKind, ModelBadge, Models, NATIVE_PROVIDERS, ReasoningMode,
    RunnableProviders, WindowGates,
};
use intentic_mobile::wire::roles::{self, AccessProfiles, FilesCeiling, RolesList};
use intentic_mobile::wire::runners::{
    self, FleetAdvice, RunnerParity, RunnersList, SessionsPlacement,
};
use intentic_mobile::wire::search::{self, FileSearch, SearchResult};

#[test]
fn models_and_accounts() {
    let mut samples = Samples::load("providers.json");
    let listings = samples.checked::<RunnableProviders>("RunnableProvidersSchema");
    let listing = &listings[1].1;
    assert_eq!(listing.native, ["claude", "grok"]);
    assert_eq!(listing.endpoints[1].kind, EndpointKind::LocalModel);
    assert_eq!(listing.endpoints[0].beside.as_deref(), Some("claude"));
    let catalogs = samples.checked::<Models>("ModelsSchema");
    let claude = &catalogs[1].1;
    assert_eq!(claude.default, "claude-opus-5-5");
    assert_eq!(
        claude.models[1].badges.as_deref(),
        Some(&[ModelBadge::Reasoning, ModelBadge::Fast][..])
    );
    assert_eq!(
        claude.models[2].helper_only.as_deref(),
        Some("instant-tier")
    );
    let google = &catalogs[2].1;
    assert_eq!(
        google.models[1].folded_into.as_deref(),
        Some("gemini-4-neon-xhigh")
    );
    let local = &catalogs[0].1;
    assert_eq!(
        local.models[1].reasoning.as_ref().unwrap().mode,
        ReasoningMode::Omit
    );
    let lists = samples.checked::<AccountList>("OauthAccountListSchema");
    let spent = &lists[1].1.accounts;
    assert_eq!(spent[1].needs_reauth, Some(true));
    let windows: Vec<_> = spent[0].usage.as_ref().unwrap().windows().collect();
    assert!(windows[0].gates.gates_nothing() && !windows[1].gates.gates_nothing());
    assert!(matches!(
        spent[1].usage.as_ref().unwrap().windows().next().map(|window| &window.gates),
        Some(WindowGates::Models { models }) if models == &["fable"]
    ));
    let placed = samples.checked::<Placed>("PlacementSchema");
    let mut accounts: Vec<_> = placed
        .iter()
        .map(|(_, placed)| placed.account.as_deref())
        .collect();
    accounts.sort_unstable();
    assert_eq!(accounts, [None, Some("claude-ada")]);
    samples.finish();
    for route in [
        providers::PROVIDERS,
        providers::PROVIDER_MODELS,
        providers::ENDPOINT_MODELS,
        providers::ACCOUNTS,
        capacity::PLACEMENT,
    ] {
        assert_daemon_route(route);
    }
    assert_eq!(
        capacity::placement_query("claude", Some("claude-opus-5-5")),
        "?provider=claude&model=claude-opus-5-5"
    );
    assert_eq!(
        capacity::placement_query("claude", None),
        "?provider=claude"
    );
    // A native provider the contract adds must be listed here, in its place.
    let natives: Vec<&str> = lock()["NativeProviderParamSchema"]["properties"]["provider"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| id.as_str().unwrap())
        .collect();
    let ours: Vec<&str> = NATIVE_PROVIDERS.iter().map(|(id, _)| *id).collect();
    assert_eq!(ours, natives);
}

#[test]
fn runners() {
    let mut samples = Samples::load("runners.json");
    let lists = samples.checked::<RunnersList>("RunnersListSchema");
    let runners = &lists[1].1.runners;
    assert_eq!(runners[1].parity, RunnerParity::Outdated);
    assert_eq!(runners[0].facts.as_ref().unwrap().cpus, 16);
    assert!(!runners[2].online);
    let advice = samples.checked::<FleetAdvice>("FleetAdviceSchema");
    assert_eq!(advice[0].1.suggestion.as_ref().unwrap().runner, "rog");
    assert_eq!(advice[1].1.mode, SessionsPlacement::Auto);
    samples.finish();
    assert_daemon_route(runners::RUNNERS);
    assert_daemon_route(runners::FLEET);
}

#[test]
fn roles() {
    let mut samples = Samples::load("roles.json");
    let lists = samples.checked::<RolesList>("RolesListSchema");
    let roles = &lists[0].1.roles;
    assert_eq!(roles[0].capabilities, ["x-company", "reddit-work"]);
    assert_eq!(roles[2].label, None);
    let profiles = samples.checked::<AccessProfiles>("AccessProfilesListSchema");
    let tools = profiles[0].1.profiles[0].tools.as_ref().unwrap();
    assert_eq!(tools.files, Some(FilesCeiling::Read));
    assert_eq!(tools.shell, Some(false));
    samples.finish();
    for route in [roles::ROLES, roles::ACCESS_PROFILES] {
        assert_daemon_route(route);
    }
}

#[test]
fn branches() {
    let mut samples = Samples::load("git.json");
    samples.checked::<GitRepos>("GitReposSchema");
    let listings = samples.checked::<GitBranches>("GitBranchesSchema");
    assert!(
        listings
            .iter()
            .any(|(_, listing)| listing.remotes.len() == 4)
    );
    let changes = samples.checked::<GitChanges>("GitChangesSchema");
    assert_eq!(
        changes[0].1.repos[1].main_branch.as_deref(),
        Some("develop")
    );
    samples.finish();
    for route in [git::REPOS, git::BRANCHES, git::CHANGES] {
        assert_daemon_route(route);
    }
}

#[test]
fn files() {
    let mut samples = Samples::load("search.json");
    let asked = samples.checked::<FileSearch>("WorkspaceSearchQuerySchema");
    assert_eq!(asked[0].1, FileSearch::new("export", 8));
    let found = samples.checked::<SearchResult>("WorkspaceSearchResultSchema");
    assert_eq!(found[1].1.groups[0].path, "src/invoices/export.ts");
    samples.finish();
    assert_daemon_route(search::SEARCH);
    assert_eq!(
        FileSearch::new("a b/c", 8).query(),
        "?query=a%20b%2Fc&mode=files&limit=8"
    );
}

#[test]
fn slash_commands() {
    let mut samples = Samples::load("commands.json");
    samples.checked::<serde_json::Value>("AgentCommandsQuerySchema");
    let published = samples.checked::<AgentCommands>("AgentCommandsSchema");
    let claude = &published[0].1.commands;
    assert_eq!(claude[1].hint.as_deref(), Some("[model]"));
    assert_eq!(claude[5].builtin, None);
    samples.finish();
    assert_daemon_route(commands::COMMANDS);
    assert_eq!(commands::commands_query(Some("codex")), "?agent=codex");
    assert_eq!(commands::commands_query(None), "");
}

#[test]
fn drafts() {
    let mut samples = Samples::load("drafts.json");
    let lists = samples.checked::<ComposerDrafts>("ComposerDraftsSchema");
    let held = &lists[1].1.drafts;
    assert_eq!(held[1].words.text, "Also cover the restore path");
    assert_eq!(held[1].words.fork_of.as_ref().unwrap()["keep"], 4);
    assert!(held[0].words.serves.is_some() && held[0].words.fresh_of.is_some());
    let writes = samples.checked::<DraftWrite>("DraftWriteSchema");
    assert_eq!(writes[0].1.base, Some(7));
    let answers = samples.checked::<DraftWritten>("DraftWrittenSchema");
    let conflicts: Vec<bool> = answers
        .iter()
        .map(|(_, answer)| answer.conflict.is_some())
        .collect();
    assert_eq!(conflicts, [true, false, true, false]);
    samples.checked::<DraftClear>("DraftClearSchema");
    samples.finish();
    for route in [drafts::DRAFTS, drafts::WRITE_DRAFT, drafts::CLEAR_DRAFT] {
        assert_daemon_route(route);
    }
}
