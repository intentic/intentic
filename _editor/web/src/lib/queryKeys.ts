import { computed, type Ref, unref } from "vue";
import type { ProcedureName } from "../client/sandbox/sandboxRpc";
import { sandboxKey } from "../app/storage/activeSandbox";

// Every cache key's path, written once: `sandboxKey` scopes to the active sandbox, so `.of()` is that sandbox's exact
// key and `.every` is the deliberate wider prefix across all sandboxes. Imports only `sandboxKey` at runtime, nothing
// app-specific, to avoid an import cycle; this is meant to be the only place a key is spelled.

// A contract read's key is derived, never declared: its route name, its input, any storage marks, then the sandbox,
// which stays last so sandboxQueryPredicate can sweep one box. `rpcPrefix` reaches every input in every box.
export const rpcPrefix = (procedure: ProcedureName): readonly string[] => [procedure];
const rpcParts = (procedure: ProcedureName, input: unknown, marks: readonly unknown[]): unknown[] => [
    procedure,
    ...(input === undefined ? [] : [input]),
    ...marks,
];
export const rpcKey = (procedure: ProcedureName, input?: unknown, ...marks: readonly unknown[]): unknown[] =>
    sandboxKey(...rpcParts(procedure, input, marks));
// The same key naming its sandbox; for the active one it equals `rpcKey`'s, so one read never becomes two entries.
export const rpcKeyAt = (sandboxId: string, procedure: ProcedureName, input?: unknown, ...marks: readonly unknown[]): unknown[] => [
    ...rpcParts(procedure, input, marks),
    sandboxId,
];

// The part of a read's key a kept answer must share with the key asked now, beside its sandbox: a project, a contact.
type KeyPart = (key: readonly unknown[]) => unknown;
const NO_PART: KeyPart = () => undefined;

/**
 * A read's last answer kept on screen while its next one is asked (`placeholderData`), only while its key and the one
 * asked now (`key`) name the same sandbox (every key ends with it, `sandboxKey`) and the same `part`. `keepPreviousData`
 * alone drew one sandbox's answer on the page of the sandbox switched to, until that one answered, or for as long as it
 * could not (2026-12-21). A new function with every key: vue-query hands an answer already kept on to the next key
 * without asking again while the function is the same one. The key asked now is read as vue-query will hand it back, its
 * refs opened: `sandboxKey` ends on the active sandbox's ref, which equalled no answered key's id, so nothing was kept.
 */
export const keepWithinSandbox = (key: Readonly<Ref<readonly unknown[]>>, part: KeyPart = NO_PART) =>
    computed(() => {
        const now = key.value.map((piece) => unref(piece));
        return <T>(previous: T | undefined, previousQuery: { readonly queryKey: readonly unknown[] } | undefined): T | undefined =>
            previousQuery !== undefined && previousQuery.queryKey.at(-1) === now.at(-1) && part(previousQuery.queryKey) === part(now) ? previous : undefined;
    });

// Changes lists refresh after a land or ref move, including the session commits shown for a selected branch.
const WORKING_REVIEW: readonly ProcedureName[] = [`git.changes`, `git.viewChanges`, `git.fileDiff`, `git.branchLandings`];
export const workingReviewKeys: readonly (readonly string[])[] = WORKING_REVIEW.map(rpcPrefix);

// An agent's review: its diff against the main line, the file diffs read from it, and where its landed work went,
// which go stale only together; every agent's in every box.
export const AGENT_REVIEW: readonly ProcedureName[] = [`agents.diff`, `agents.fileDiff`, `agents.history`];
export const agentReviewPrefixes: readonly (readonly string[])[] = AGENT_REVIEW.map(rpcPrefix);

// The contract reads each name the daemon pushes stands for (WORKSPACE_STATE_FILES, RUNTIME_DOMAIN_BINDINGS, an
// extension's `contributes.files`, runtime paths joined by `/`), since the daemon's tables name cache entries and a read
// is filed under its route name, the shell's and an extension's `api.sandbox.readKey(...)` alike.
// A raw read that no procedure stands for (the paired-machine rosters, the sync state, the runners list: the families
// below) needs no entry here. It is filed under the pushed path itself (`hosts`, `webext`, `phones`, `runners`,
// `sync-health`), which `pushedKeys` returns first, so the daemon's push of the domain reaches it and everything else
// that path names.
const PUSHED_READS: Readonly<Record<string, readonly ProcedureName[]>> = {
    // The activity extension's status card: the daemon's activity domain, and the config files its manifest names.
    "activity-status": [`activity.status`],
    // A file arriving, landing, stopped or put in a folder, whoever sent it here; and what filing goes by, moving.
    downloads: [`downloads.list`, `downloads.filing`],
    // A dev server starting or stopping: each monorepo's app list.
    apps: [`workspace.appsList`],
    // The approvals queue, by its directory's write or the daemon's own domain; hook sets and held automation wakes ride it,
    // living off /work.
    approvals: [`approvals.list`, `approvals.hookRequests`, `automations.pendingList`],
    // A held automation wake parked, approved or rejected, by the file binding releases before 2026-10-12 pushed on.
    "automation-approvals": [`automations.pendingList`],
    // What needs a hand in the next few minutes: raised, answered, lapsed, or told what came of it.
    alerts: [`alerts.list`],
    // The automations extension's manifest names its own files by this.
    automations: [`automations.list`],
    // The lists worked through in batches: what one is, or its ledger moving with a batch.
    backlogs: [`backlogs.list`, `backlogs.items`],
    // Who no agent is started on by itself: one flagged, lifted or kept, or an input stopped (the `blocks` domain).
    blocks: [`blocks.list`, `blocks.inputs`],
    // A profile's bookmarks moving, from any window: the star, the bar and the manager read them.
    bookmarks: [`bookmarks.list`],
    browsers: [`system.browsers`],
    // A probe finding a card's status moved; also what a connection taken from the hub landing here moves (hub-reconcile.ts),
    // which the hub's own read shows.
    capabilities: [`capabilities.list`, `hub.state`],
    // A plan's sizes coming in, a copy moving, somebody let in to copy from here (the `copies` domain).
    copies: [`copies.state`],
    // The CI sweep's board, which the pipelines board, its rail badge and the CI trigger's delivery note all read.
    "ci-runs": [`ci.runs`],
    desktop: [`system.desktop`],
    devices: [`system.devices`],
    // The disk watch: the attention row's level and the Storage card's measurement.
    disk: [`system.diskPressure`, `system.storage`],
    // A model connection's tool-call test starting or landing (the `endpoints` domain).
    "endpoint-tool-calls": [`endpoints.toolCalls`],
    extensions: [`extensions.list`],
    // What waits for tonight's agents (the `findings` domain, and the file that keeps when they start).
    findings: [`findings.list`],
    "git/changes": WORKING_REVIEW,
    // Whether the work is backed up moved (the `backup` domain): the restore points, the review banner and the attention list.
    "git-backup": [`git.backup`],
    // A standing yes written by a card or taken back, outside any need's answer: only the Allowed list reads them.
    grants: [`needs.grants`],
    // A step promised for later that the sandbox holds moved (the `intents` domain): a commit queued on its message, a
    // conflict fix queued on a turn, each pressed, taken back, made or ended.
    intents: [`git.queuedCommits`, `agents.queuedFixes`],
    // Local model weights moving: a download's bytes and its end (the `local-models` domain).
    "local-model-fit": [`endpoints.localModelFit`],
    "loop-designs": [`loops.designs`],
    manifests: [`system.manifestProblems`],
    // A program with a window installed, removed, started or stopped, or its install moving (the `apps` domain): the
    // Apps view's docks, Get apps and an app's page.
    "native-apps": [`nativeApps.state`],
    // What agents wait on people for: the chat's need cards, the conversation strip, the board and the inbox share it.
    needs: [`needs.list`, `needs.grants`],
    "needs-you": [`system.needsYou`],
    // Which conversations opened a note, one removed, or a note's file changing (useNotes.ts binds each notes folder here).
    notes: [`notes.list`],
    panels: [`panels.list`],
    // A role is placed on a model setup as a job is, so the jobs list holds the roles too.
    roles: [`roles.list`, `roles.kit`, `settings.modelRoles`],
    // The organisation's policy as this sandbox holds it: a rule changed, a section opened or closed, an ask answered.
    "org-policy": [`org.policy`],
    // The forward table moving: the rail's exposure indicator, Preview's targets and the preview extension's ports view.
    ports: [`ports.list`],
    // A phone dialling in, what it reported, and its rules, their exceptions and the requests on them moving (the `phones`
    // domain, which the roster of paired phones is filed under as well).
    phones: [`phoneRules.list`, `phoneRules.signals`],
    // A write under `public/`, through the preview extension's manifest: its outbox view and the shell's Preview target.
    public: [`public.list`],
    "privacy-log": [`privacy.log`],
    "rule-firings": [`settings.firings`],
    "safety-log": [`safety.log`],
    "safety-policy": [`safety.policy`],
    secrets: [`secrets.list`, `secrets.inventory`, `secrets.gates`],
    // A credential ask raised to the owner's computers or answered there (the `keyring-needs` domain).
    // A take from the connections hub waits on one of those answers, so the hub's read moves with it.
    "secrets-wants": [`secrets.wants`, `hub.state`],
    settings: [`settings.get`],
    skills: [`skills.list`, `skills.read`],
    // A speech model's download moving, ending or removed (the `local-models` domain too): the Voice group's list.
    "speech-models": [`speech.models`],
    subagents: [`system.subagents`],
    terminals: [`system.terminals`],
    // An automatic update's state rides /info, beside everything else the update card reads.
    update: [`system.info`],
    "workflow-runs": [`workflows.runs`],
    workflows: [`workflows.list`],
};

// Every prefix a pushed key path makes stale: its own, which an extension's `api.key(...)` or a family below is filed
// under, then the contract reads it stands for.
export const pushedKeys = (path: readonly string[]): readonly (readonly string[])[] => [
    path,
    ...(PUSHED_READS[path.join(`/`)] ?? []).map(rpcPrefix),
];

// One family of cache entries: `of(...variant)` scopes the active sandbox (variant before the appended id); `every` is
// the deliberate wide prefix across variants and sandboxes; `ofSandbox` names one explicitly.
export interface QueryFamily {
    readonly of: (...extra: readonly unknown[]) => unknown[];
    readonly ofSandbox: (sandboxId: string, ...extra: readonly unknown[]) => unknown[];
    readonly every: readonly string[];
}

const family = (...path: readonly string[]): QueryFamily => ({
    of: (...extra) => sandboxKey(...path, ...extra),
    ofSandbox: (sandboxId, ...extra) => [...path, ...extra, sandboxId],
    every: path,
});

// The sandbox list itself (`["sandbox","list"]`, useSandbox) has no family here: it is the registry of all sandboxes,
// not data from one, and giving it one would close an import loop useSandbox needs open at module-init time.

// A family names what is not one contract read: a composite of several calls, a projection of an answer, a
// non-contract route, the platform's account-wide state, or a key an extension shares by name.

// ---- workspace ----

// Search results by page, as an infinite query holds them.
export const WORKSPACE_SEARCH = family(`workspace`, `search`);

// ---- git ----

export const GIT_LOG = family(`git`, `log`);

// ---- agents ----

// A conversation's transcript, projected into the reading the chat hydrates from (`agentTranscript.ts`).
export const AGENTS = family(`agents`);

// The hosted plan belongs to the person, not the sandbox; keyed under `.every` since scoping it would cache a
// disagreeing copy per sandbox.
export const HOSTED_PLAN = family(`hosted-plan`);
// Deleted sandboxes still inside their recovery window. Account-wide like the sandbox list, never one box's data.
export const SANDBOX_TRASH = family(`sandbox-trash`);
// The organisations the account is in, with its role in each: the account's access map draws them beside the account.
export const ACCOUNT_ORGS = family(`account-orgs`);
// Settings ▸ Organisation's own reads: the organisations the account is in, whole, and one of them in detail by its id.
export const ORG_LIST = family(`org-list`);
export const ORG_DETAIL = family(`org-detail`);

// ---- sandbox surfaces ----

// Every monorepo's apps for the preview list (`of([...repos])`), one per-repo read each; the daemon's runtime push
// invalidates the bare `apps` prefix on any dev-server change. The repo list rides as ONE array element, so no key made
// of plain names (an extension's `api.sandbox.key("apps", repo)`) can ever equal it and store another shape under it.
export const APPS = family(`apps`);
export const BUNDLE_EXPORTS = family(`bundle-exports`);
export const ENGINES = family(`engines`);
export const ENVIRONMENT = family(`environment`);
export const ENVIRONMENT_CONTENTS = family(`environment-contents`);
// The machines paired with this sandbox, one roster each, read by every dialog, row and badge that names them. These
// are raw reads (`sandboxRaw`), not contract procedures, so their keys are the families' own, and the daemon's push of
// the matching domain (RUNTIME_DOMAIN_BINDINGS: `hosts`, `webext`, `phones`, `runners`) refreshes whichever are on screen.
export const PAIRED_HOSTS = family(`hosts`);
export const PAIRED_BROWSERS = family(`webext`);
export const PAIRED_PHONES = family(`phones`);
// The machines it can hand a conversation to.
export const RUNNERS = family(`runners`);
export const REGISTRY = family(`registry`);
export const SANDBOX_MEMBERS = family(`members`);
// The platform's invite records for this sandbox (invite.list): whose invite still waits, and whose ran out.
export const SANDBOX_INVITES = family(`invites`);
// The control tokens minted against this sandbox (GET /system/control/tokens), as Sandbox ▸ Map reads them; the Access
// tab keeps its own list, the one it mints into and revokes.
export const CONTROL_TOKENS = family(`control-tokens`);
// The projects the active sandbox's repos could claim (GET /account/projects/suggest), for Settings ▸ Projects.
export const PROJECT_SUGGESTIONS = family(`project-suggestions`);
// The Contacts tab's reads: the threads the daemon shows the reader (GET /s2s/threads,
// also the tab's badge and a count on the sandbox's attention), one thread's messages, the contacts, this sandbox's own
// identity, what waits in the outbox, the tasks contacts handed this sandbox (GET /s2s/tasks, also in the badge), this
// sandbox's directory listing (GET /s2s/me/listing), the other platforms it is listed on (GET /s2s/me/listing/platforms,
// under the listing's own path so the daemon's `directory` push refreshes both) and one directory search (GET
// /s2s/directory), by its words, and the chats that follow a contact (GET /s2s/follows). Who is writing here (GET /s2s/typing) moves by the second under a push of its own, so
// it is no part of the threads.
export const S2S_THREADS = family(`s2s-threads`);
export const S2S_THREAD = family(`s2s-thread`);
export const S2S_CONTACTS = family(`s2s-contacts`);
export const S2S_ME = family(`s2s-me`);
export const S2S_OUTBOX = family(`s2s-outbox`);
export const S2S_TASKS = family(`s2s-tasks`);
export const S2S_FOLLOWS = family(`s2s-follows`);
export const S2S_TYPING = family(`s2s-typing`);
// Calls ringing or going on (GET /s2s/live-calls), under a push of their own (runtime-state.ts `live-calls`).
export const S2S_LIVE_CALLS = family(`s2s-live-calls`);
export const S2S_ATTESTATIONS = family(`s2s-attestations`);
export const S2S_LISTING = family(`s2s-listing`);
export const S2S_LISTED_ON = family(`s2s-listing`, `platforms`);
export const S2S_DIRECTORY = family(`s2s-directory`);
// What the signed-in person's own grant allows (GET /members/self), read for a writer, whose tier alone does not say
// whether it runs agents.
export const SANDBOX_SELF_ACCESS = family(`members-self`);
// What people on the roster have asked the owner for (GET /members/requests), read beside the roster on the owner's
// Access tab and counted on the sandbox's attention; the daemon's `access-requests` push refreshes it and the line above.
export const ACCESS_REQUESTS = family(`access-requests`);
// Desktop sync's sandbox-level state (GET /system/sync): the one read behind the sync badges and the sync dialog.
export const SYNC_HEALTH = family(`sync-health`);
// The voices this sandbox can speak with (GET /speech/voices), read by the Agent tab's Voice card. Not one contract read
// and pushed by no domain: the card refetches it itself after a voice setting is saved, since whether the connected
// provider's key resolves is part of the answer.
export const SPEECH_VOICES = family(`speech-voices`);
