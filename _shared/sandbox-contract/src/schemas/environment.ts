// environment: the overlay Dockerfile extending the sandbox image
import { z } from "zod";
import { EnvironmentHardwareSchema } from "./hardware-needs.js";
import { AutoUpdateHoldSchema } from "./updates.js";
// The approved overlay is daemon-composed (pinned FROM + capability fragments + the owner-approved custom section) from its
// inputs on every read. Status is derived, never stored:
// pending rebuild: rebuildPending(approved.hash, appliedHash) (state/sandbox-build.ts); applied otherwise.
// proposed: proposal present with a hash different from custom's.

const environmentFileSchema = z.object({ content: z.string(), hash: z.string() });
// What the live container has that the image did not put there; anything outside /work dies with the container. Two
// channels, apt's own log and an mtime sweep, because dpkg-unpacked files keep archive mtimes invisible to the sweep.
export const EnvironmentDriftSchema = z.object({
    // PID 1's start; a snapshot whose bornAt differs from the running container's means no drift, not stale drift.
    bornAt: z.number(),
    // When the probe ran.
    at: z.number(),
    // Debian packages installed since the container was born, from /var/log/dpkg.log.
    apt: z.array(z.string()),
    // System paths (outside /work) newer than the container, collapsed so a browser download is one entry.
    paths: z.array(z.string()),
});
export type EnvironmentDrift = z.infer<typeof EnvironmentDriftSchema>;
// How a runtime install was made; decides whether the daemon can draft a Dockerfile step mechanically
// (apt/cargo/npm/rustup-target) or must surface it for a person (pip, or "other": a curl|sh that could embed anything).
export const RuntimeInstallKindSchema = z.enum(["apt", "pip", "cargo", "npm", "rustup-target", "playwright", "gem", "pipx", "go", "other"]);
export type RuntimeInstallKind = z.infer<typeof RuntimeInstallKindSchema>;
// One tool's install history across sessions: a session that retries an install needed it once (the unit of
// recurrence). Persisted under /work so it survives container recreates.
export const RuntimeInstallSchema = z.object({
    tool: z.string(),
    kind: RuntimeInstallKindSchema,
    // Distinct conversation ids that installed it, capped; length is the recurrence count that gates drafting.
    sessions: z.array(z.string()),
    // The most recent install commands, capped, secrets already masked to references by the harness.
    commands: z.array(z.string()),
    firstAt: z.number(),
    lastAt: z.number(),
    count: z.number(),
    // The owner rejected an auto-drafted step for this tool: never propose it again until this is cleared.
    declinedAt: z.number().optional(),
    // Installed by name with `environment install`, which proposed its step at once: the auto-drafter neither drafts it
    // a second time nor holds a frozen draft or a dismissal against it, and the card's runtime rows leave it out, since
    // it is already a draft or an approved block there. Cleared by `environment remove`.
    explicitAt: z.number().optional(),
});
export type RuntimeInstall = z.infer<typeof RuntimeInstallSchema>;
// How an app installed by name (`environment install`) is installed, live and in its overlay step. Debian packages
// only: Flathub apps install inside a sandbox container but cannot run there without `--privileged` (bubblewrap needs
// a user namespace with pivot_root, a loopback address and a writable /proc/sys), so they are not offered.
export const AppManagerSchema = z.enum(["apt"]);
export type AppManager = z.infer<typeof AppManagerSchema>;
// A request for steps in the image's custom section, as the needs list carries it (schemas/needs.ts NeedSubjectSchema).
export const EnvironmentNeedSchema = z.object({
    kind: z.literal("environment"),
    tool: z.string().min(1).describe("What the steps install, the name the proposal is filed under."),
    steps: z.string().min(1).describe("The Dockerfile steps proposed for the image's custom section: RUN, ENV and ARG NAME=value lines only."),
    approvedHash: z.string().optional().describe("The overlay these steps were approved into; met once the running container was built from it."),
    app: AppManagerSchema.optional().describe(
        "An app installed by name (`environment install`): already installed in the running container, with steps the daemon wrote for this package manager.",
    ),
    remove: z
        .literal(true)
        .optional()
        .describe("Takes that app's approved steps back out of the image instead of adding them: `steps` are what goes."),
    replacedBy: z
        .array(z.string())
        .optional()
        .describe(
            "With `remove`: a hand-written block retired for the Nix profile (`environment retire`), and the profile's attributes that give what it gave, each declared and built when it was asked.",
        ),
    without: z
        .array(z.string())
        .optional()
        .describe("With `replacedBy`: commands and variables the block gave that the profile does not, named on purpose by the agent that asked."),
});
export type EnvironmentNeed = z.infer<typeof EnvironmentNeedSchema>;
// A draft the owner already answered (approved, removed or declined), by its tool and the hash of its steps: the same
// file coming back with an agent's land, which still carries it on its branch, proposes nothing. An agent asking again
// (`environment propose`) clears its tool's entries.
export const SettledDraftSchema = z.object({ tool: z.string(), hash: z.string(), at: z.number() });
export type SettledDraft = z.infer<typeof SettledDraftSchema>;
// One overlay the daemon composed, by the hash a rebuild is stamped with, and the sections it carried, each by the hash
// of its trimmed steps: capability fragments unnamed, custom-section blocks by name. Kept so "is this in the image" is
// answered against the overlay the running container was actually built from, which is rarely the newest one composed:
// every approval, capability change and daemon update composes again, and a rebuild builds whatever was newest then.
export const EnvironmentCompositionSchema = z.object({
    hash: z.string(),
    at: z.number(),
    // In the order the build has them, which steps added later follow (environment/block-order.ts).
    blocks: z.array(z.object({ name: z.string(), hash: z.string() })),
    // The hash these steps have in the listed order, where this overlay has them in another: what two sandboxes that
    // installed the same steps in another order are compared by.
    listedHash: z.string().optional(),
});
export type EnvironmentComposition = z.infer<typeof EnvironmentCompositionSchema>;
// A draft the daemon wrote on its own (a recurring runtime install, a cache-rule revision of an approved block), by the
// name its file carries and the hash of its steps. A draft that later vanishes with no answer on record was thrown away
// by hand (the Changes panel's discard, a git clean): that is read as a no, rather than writing it back on the next
// sweep. `install` is the ledger entry an auto-draft came from, which a no declines.
export const EnvironmentOfferSchema = z.object({
    tool: z.string(),
    hash: z.string(),
    at: z.number(),
    install: z.string().optional(),
});
export type EnvironmentOffer = z.infer<typeof EnvironmentOfferSchema>;
// A file in the workspace that installs a ledger tool itself, found by the drift sweep (install-owners.ts): a script
// (`image: false`), which puts it back whenever a run needs it, or a project's own Dockerfile (`image: true`), which
// installs it for that project's image rather than this sandbox's. `path` is workspace-relative.
export const InstallOwnerSchema = z.object({ tool: z.string(), path: z.string(), image: z.boolean() });
export type InstallOwner = z.infer<typeof InstallOwnerSchema>;
// The sweep's last look for those files, replaced whole each pass: the repo can drop an install as well as add one.
export const InstallOwnersSchema = z.object({ at: z.number(), found: z.array(InstallOwnerSchema) });
export type InstallOwners = z.infer<typeof InstallOwnersSchema>;
export const RuntimeInstallsFileSchema = z.object({
    installs: z.array(RuntimeInstallSchema),
    // Absent on a ledger written before the sweep looked for them.
    owners: InstallOwnersSchema.optional(),
    // The last drift snapshot, persisted so a daemon restart does not blank the card until the next sweep.
    drift: EnvironmentDriftSchema.optional(),
    // Drafts already answered, newest last and capped; absent on a ledger written before removal existed.
    settled: z.array(SettledDraftSchema).optional(),
    // Overlays composed, oldest first and capped; absent on a ledger written before they were kept.
    compositions: z.array(EnvironmentCompositionSchema).optional(),
    // Drafts the daemon wrote that nobody has answered yet; absent on a ledger written before they were kept.
    offered: z.array(EnvironmentOfferSchema).optional(),
});
export type RuntimeInstallsFile = z.infer<typeof RuntimeInstallsFileSchema>;
// What the daemon advises for a row nobody has answered yet, and the one fact it rests on (install-advice.ts):
// add: sessions keep needing it and the container has it now (`recurring`).
// dismiss: a repo script puts it back whenever a run needs it (`repo-script`), a project's own Dockerfile installs it for
//   that image (`project-image`), or nobody has installed it in weeks (`unused`; such a row is `stale` too).
// wait: nothing to decide yet: one session so far (`one-session`), or the container was rebuilt since and nobody has
//   needed it again (`gone`).
// `path` is the workspace file a repo-script or project-image reason names.
export const InstallAdviceSchema = z.object({
    verdict: z.enum(["add", "dismiss", "wait"]),
    reason: z.enum(["recurring", "repo-script", "project-image", "unused", "one-session", "gone"]),
    path: z.string().optional(),
});
export type InstallAdvice = z.infer<typeof InstallAdviceSchema>;
// Ledger entry as the Environment card shows it: recurrence joined with whether it's present in the live container
// (drift-corroborated), drafted, or declined.
export const EnvironmentRecurringSchema = z.object({
    tool: z.string(),
    kind: RuntimeInstallKindSchema,
    sessions: z.number(),
    // The evidence behind the count, so the owner judges the need without opening the ledger: the conversations that
    // installed it (newest last, capped) and the last few commands that did, secrets already masked. Absent from a daemon
    // released before they were carried.
    sessionIds: z.array(z.string()).optional(),
    commands: z.array(z.string()).optional(),
    lastAt: z.number(),
    live: z.boolean(),
    drafted: z.boolean().optional(),
    declined: z.boolean().optional(),
    // Step that would bake this tool; absent means the fix needs judgement and the card offers an agent instead.
    step: z.string().optional(),
    // Absent once the row is answered (drafted or declined), and from a daemon released before advice.
    advice: InstallAdviceSchema.optional(),
    // Nobody has installed it in weeks and the container lacks it: the card folds it away with the dismissed rows, and
    // it comes back by itself the next time a session installs it.
    stale: z.boolean().optional(),
    // Rows installed by one shared command carry the same id, so the card answers a batch once; absent on a row alone.
    group: z.string().optional(),
    // What each installing session was about, by the title the board shows it under, keyed by its id in `sessionIds`.
    sessionTitles: z.record(z.string(), z.string()).optional(),
});
export type EnvironmentRecurring = z.infer<typeof EnvironmentRecurringSchema>;
// Owner's decision on one recurring-install entry:
// adopt: writes the tool's overlay draft now.
// dismiss: tombstones it so nothing proposes it again.
// restore: undoes a dismissal.
export const EnvironmentRuntimeDecisionSchema = z.object({
    tool: z.string().min(1),
    decision: z.enum(["adopt", "dismiss", "restore"]),
});
export type EnvironmentRuntimeDecision = z.infer<typeof EnvironmentRuntimeDecisionSchema>;
// What moved in the checkout mounted into a dev sandbox relative to the running container (environment/checkout-freshness.ts):
//   no-dev-mounts / dependencies / dockerfile / bins / skills / policy → needs a full image rebuild (`pnpm rebuild:sandbox`)
//   dist / source / netd                                               → picked up by a fast daemon restart (`dev-restart.sh`)
export const CheckoutChangeKindSchema = z.enum(["no-dev-mounts", "dependencies", "dockerfile", "bins", "skills", "policy", "dist", "source", "netd"]);
export type CheckoutChangeKind = z.infer<typeof CheckoutChangeKindSchema>;

export const CheckoutFreshnessSchema = z.object({
    state: z.enum(["current", "restart", "rebuild"]),
    changes: z.array(CheckoutChangeKindSchema),
    // Third-party daemon dependencies missing from the image's deploy lockfile (e.g. `zod 4.6.5 → 4.6.7`), capped.
    missingDeps: z.array(z.string()).max(6).optional(),
    // Whether `/opt/sandbox/dist` is bind-mounted from the checkout so `dev-restart.sh` works.
    devMounts: z.boolean(),
    // Short git SHA of the checkout's HEAD when readable.
    head: z.string().optional(),
});
export type CheckoutFreshness = z.infer<typeof CheckoutFreshnessSchema>;

// A base that was built on the host rather than published, which is what a dogfooding checkout runs: the recipe is
// rebuilt from that checkout, and a registry update would move the sandbox off it. `root` is the checkout's path out
// there (SANDBOX_DEV_ROOT), absent on a sandbox that was handed a local image without one. `checkout` reports whether
// the mounted checkout moved past this running container, and whether a fast restart or a full image rebuild is needed.
export const EnvironmentLocalImageSchema = z.object({
    base: z.string(),
    root: z.string().optional(),
    checkout: CheckoutFreshnessSchema.optional(),
});
export type EnvironmentLocalImage = z.infer<typeof EnvironmentLocalImageSchema>;
// A rebuild the owner asked to start by itself at a quiet moment, kept by the sandbox rather than the page that
// asked, so a page closed or a phone locked meanwhile does not lose it. Held in the sandbox's memory: a restart of the
// sandbox for any other reason drops it, and the card offers the rebuild again.
export const EnvironmentRebuildWaitSchema = z.object({
    // The approved overlay it builds, and the connected device that runs it.
    hash: z.string(),
    host: z.string(),
    requestedAt: z.number(),
    // waiting: until a quiet moment. rebuilding: handed to the device, which restarts this sandbox at the end.
    // failed: the device refused or could not be reached; said until the owner dismisses it or asks again.
    phase: z.enum(["waiting", "rebuilding", "failed"]),
    // The agents it waits on, by the title the board shows them under; empty once it is no longer waiting.
    waitingOn: z.array(z.string()),
    // (2026-12-23) Everything it waits on now, the agents of `waitingOn` among them; empty once it is no longer waiting.
    // Absent from a daemon older than it, which waited for its agents alone.
    holds: z.array(AutoUpdateHoldSchema).optional(),
    // The device's own words for a failed one.
    message: z.string().optional(),
    // (2026-12-09) The change is put into the running sandbox (`ic sandbox apply`) rather than rebuilt: it restarts
    // nothing, so it is handed to the device at once, never held.
    live: z.literal(true).optional(),
});
export type EnvironmentRebuildWait = z.infer<typeof EnvironmentRebuildWaitSchema>;
// Asks for that rebuild: the approved overlay's hash and the device that rebuilds this sandbox. `live` asks for it to
// be applied without a restart instead (`liveApply` on the environment says when that can be).
// (2026-12-19) The host a hosted sandbox's rebuild names, where a device's id stands elsewhere: intentic's platform, which
// builds it on a machine of its own and restarts the sandbox onto it (the daemon's system/updates/hosted-self-change.ts).
export const HOSTED_REBUILD_HOST = "intentic";
export const EnvironmentRebuildWhenIdleSchema = z.object({ host: z.string().min(1), hash: z.string().min(1), live: z.boolean().optional() });
export type EnvironmentRebuildWhenIdle = z.infer<typeof EnvironmentRebuildWhenIdleSchema>;
// A CHECKOUT REBUILD'S RESTART, LET THROUGH AT A QUIET MOMENT. The rebuild holds at its swap gate (the hold file,
// dev-rebuild-log.ts) and the sandbox, which is the one that knows what a restart would cut, lets it through then. Kept
// by the sandbox for the same reason as the rebuild wait above, and in memory for the same reason: this sandbox
// restarting for anything else is the interruption it was waiting to spare.
export const EnvironmentDevSwapWaitSchema = z.object({
    // The connected device that runs the rebuild, and so holds its gate.
    host: z.string(),
    requestedAt: z.number(),
    // waiting: the gate is held until a quiet moment. released: let through, the restart is under way.
    // failed: the device could not be told; said until the owner picks again.
    phase: z.enum(["waiting", "released", "failed"]),
    // The agents it waits on, by the title the board shows them under; empty once it is no longer waiting.
    waitingOn: z.array(z.string()),
    // (2026-12-23) Everything it waits on now, the agents of `waitingOn` among them; empty once it is no longer waiting.
    // Absent from a daemon older than it, which waited for its agents alone.
    holds: z.array(AutoUpdateHoldSchema).optional(),
    // The device's own words for a failed one.
    message: z.string().optional(),
});
export type EnvironmentDevSwapWait = z.infer<typeof EnvironmentDevSwapWaitSchema>;
// Asks for that wait: the device the rebuild runs on.
export const EnvironmentDevSwapWhenIdleSchema = z.object({ host: z.string().min(1) });
export type EnvironmentDevSwapWhenIdle = z.infer<typeof EnvironmentDevSwapWhenIdleSchema>;
// (2026-12-09) WHETHER THE CHANGE WAITING FOR A REBUILD CAN GO INTO THE RUNNING SANDBOX WITHOUT A RESTART, as the daemon
// can tell from the overlays alone (environment/live/live-apply.ts): the approved blocks were only appended to the ones the
// running build carries, and no runtime flag changed. The device's ic has the last word (`ic sandbox apply`), comparing
// the two builds' layers, and refuses with its reason what the overlays could not show (a base image moved since).
export const EnvironmentLiveApplySchema = z.object({
    eligible: z.boolean(),
    // Why not, in the owner's words; absent when eligible.
    reason: z.string().optional(),
});
export type EnvironmentLiveApply = z.infer<typeof EnvironmentLiveApplySchema>;
// (2026-12-09) WHAT A LIVE APPLY PUT INTO THIS CONTAINER, as ic writes it into the container's own filesystem at
// LIVE_ENVIRONMENT_PATH (_hosts/ic/src/sandbox/live_apply/commit.blood MARKER_PATH), last, once every file is in place. It
// lives exactly as long as the files it describes: both go when the container is recreated. `from` is the overlay hash
// the container was created with (its SANDBOX_ENVIRONMENT_HASH; null for a stock image), which the daemon matches before
// it believes the rest. `env` is the new build's `ENV` values the processes the daemon starts from now on get.
export const LIVE_ENVIRONMENT_PATH = "/var/lib/intentic/live-environment.json";
export const LiveEnvironmentSchema = z.object({
    format: z.literal(1),
    hash: z.string().min(1),
    from: z.string().nullable().optional(),
    image: z.string().optional(),
    imageId: z.string().optional(),
    at: z.number().optional(),
    layers: z.number().optional(),
    env: z.record(z.string(), z.string()).default({}),
});
export type LiveEnvironment = z.infer<typeof LiveEnvironmentSchema>;
// (2026-12-09) A RELEASE PUT INTO THIS CONTAINER WITHOUT RECREATING IT (`ic sandbox update`, when the release changes only
// the image's per-commit stage), as ic writes it at LIVE_UPDATE_PATH (_hosts/ic/src/sandbox/live_apply/update_decide.blood
// MARKER_PATH): `switching` before the first file is touched, `done` last, once the new trees are in place. A container's
// environment is fixed for its life, so the values the update moves (`env`: the rollback target SANDBOX_PREVIOUS_IMAGE, the
// base's digest SANDBOX_BASE_DIGEST, the channel SANDBOX_CHANNEL) are here, beside what they were (`was`, null for unset),
// which the daemon matches against its own environment before it believes them. Like the files it describes, it goes when
// the container does.
export const LIVE_UPDATE_PATH = "/var/lib/intentic/live-update.json";
export const LiveUpdateSchema = z.object({
    format: z.literal(1),
    state: z.string(),
    at: z.number().optional(),
    image: z.string().optional(),
    imageId: z.string().optional(),
    // The image the container ran before, and the one it was created from.
    from: z.string().optional(),
    created: z.string().optional(),
    baseId: z.string().nullable().optional(),
    hash: z.string().nullable().optional(),
    // How the update restarted onto the new trees: the daemon alone, or the whole container (netd or the entrypoint moved).
    restart: z.enum(["daemon", "container"]).optional(),
    env: z.record(z.string(), z.string()).default({}),
    was: z.record(z.string(), z.string().nullable()).default({}),
});
export type LiveUpdate = z.infer<typeof LiveUpdateSchema>;
export const EnvironmentSchema = z.object({
    proposal: environmentFileSchema.optional(),
    // The owner-approved agent-written custom section (.intentic/config/environment.custom.Dockerfile).
    custom: environmentFileSchema.optional(),
    approved: environmentFileSchema.optional(),
    // sha256 of the overlay the running container was built from (SANDBOX_ENVIRONMENT_HASH), or the one a live apply put
    // into it since (LiveEnvironmentSchema); absent = stock image.
    appliedHash: z.string().optional(),
    // Present while the approved overlay waits for a rebuild on a sandbox a device runs (not a hosted one): whether it can
    // be applied without a restart instead.
    liveApply: EnvironmentLiveApplySchema.optional(),
    // config.sandbox.name, the UI derives the rebuild one-liner's slug from it.
    container: z.string().optional(),
    // What the live container has beyond the image; absent until this container's first sweep.
    drift: EnvironmentDriftSchema.optional(),
    // Runtime installs worth the owner's attention: recurring across sessions, or present-and-doomed right now.
    recurring: z.array(EnvironmentRecurringSchema).optional(),
    // Absent on a sandbox running a published image, which is every sandbox but a dogfooding one.
    localImage: EnvironmentLocalImageSchema.optional(),
    // Set only on a sandbox Docker Compose runs (SANDBOX_MANAGER): it updates with `docker compose pull && up` from the
    // folder holding its file, so the update card offers that rather than an `ic` swap. Absent from an older daemon too,
    // which is why the card still names the compose way beside the `ic` one when it cannot tell.
    manager: z.literal("compose").optional(),
    // Beside `manager`: the file a Compose sandbox's file reads its credentials from (`env_file:`, COMPOSE_CREDENTIALS_FILE
    // in @intentic/sandbox-run). Absent where they are interpolated from the folder's `.env`, as setup wrote them before
    // 2026-11-23, so the rebuild card renders the file that way again.
    composeCredentials: z.string().optional(),
    // A rebuild waiting for a quiet moment, or started or refused at one; absent when none is asked.
    rebuildWhenIdle: EnvironmentRebuildWaitSchema.optional(),
    // A checkout rebuild's restart held until a quiet moment; absent when none is asked.
    devSwapWhenIdle: EnvironmentDevSwapWaitSchema.optional(),
    // This sandbox can hold a rebuild until a quiet moment (POST /environment/rebuild-when-idle), and resume the
    // turns a restart the owner starts cuts when asked (a device swap's `resumeTurns`). Absent from one too old to,
    // where the rebuild dialog offers only "Rebuild now" and the cut turns wait to be continued, as before.
    waitsForAgents: z.literal(true).optional(),
    // Present once this sandbox has a Nix profile (`environment nix`, src/environment/nix/nix-profile.ts), with the
    // generation it runs: the card is drawn for it on a sandbox with no overlay, which would otherwise read as "no
    // environment changes yet" while the profile carries a toolchain. Absent from a daemon older than it.
    nixProfile: z.object({ generation: z.number().int().positive().optional() }).optional(),
    // (2026-12-09) The approved custom blocks that could move into the Nix profile (src/environment/nix/nix-coverage.ts):
    // every one but those that read as the image's alone (a GPU stack, a service, a vendor .deb, an app installed by
    // name) and those an agent recorded as staying (`environment retire --keep`). Present only where this sandbox has a
    // Nix store to move them into and at least one block qualifies: the card's "Move to Nix" offer.
    nixMigration: z.object({ blocks: z.array(z.string()).min(1) }).optional(),
    // (2026-12-29) What a computer must have to run this environment, and which of it the one this sandbox is on lacks.
    // Said even where nothing is asked for; absent from a daemon too old to be told.
    hardware: EnvironmentHardwareSchema.optional(),
});
export type Environment = z.infer<typeof EnvironmentSchema>;
export const EnvironmentApproveSchema = z.object({ hash: z.string().min(1) });
// What the sandbox has, not how it was built. Names, grouping and rationale come from the recipe; presence and version
// come from probing the sandbox itself, so a version is never guessed, only reported when probed.

const environmentToolSchema = z.object({
    // The binary as it is invoked (`rustc`, `ffmpeg`), because that is what somebody types next.
    name: z.string(),
    // What the binary itself reports, absent when it is not installed (yet) or answers no version flag.
    version: z.string().optional(),
});
export const EnvironmentItemSchema = z.object({
    id: z.string(),
    // The block's own name, how the thing is referred to, not the packages it happens to install.
    name: z.string(),
    // Why it is here, and whether the reader may remove it:
    // custom: an agent asked for it and the owner approved it for this workspace.
    // capability: the cost of a capability the owner turned on.
    // base: comes with every sandbox; nobody's decision.
    origin: z.enum(["custom", "capability", "base"]),
    // Which capability/extension/pack pulled it in, for an origin the reader did not choose item by item.
    originLabel: z.string().optional(),
    // What kind of thing pulled a capability row in, so the reader is sent to the place that turns it off: a connected
    // capability, a workspace extension, a connected AI account's runtime, or the privacy shield's readers (which no
    // capability card holds). Absent on custom and base rows, and from a sandbox older than the distinction.
    source: z.enum(["capability", "extension", "provider", "privacy"]).optional(),
    // Observed, not inferred:
    // active: the probe found it.
    // after-rebuild: the recipe has it, the container does not yet.
    // awaiting-approval: it is in a proposal nobody has approved yet.
    state: z.enum(["active", "after-rebuild", "awaiting-approval"]),
    // Every binary this block puts on PATH, with its version. Usually one; a toolchain is several.
    tools: z.array(environmentToolSchema),
    // Further packages the block installs with no command (libraries, headers); a count, not a list.
    extras: z.number().optional(),
    // One standalone line, from the block's opening comment, the part everyone reads.
    purpose: z.string().optional(),
    // Full comment as prose, overlapping `purpose` by design rather than continuing past it.
    detail: z.string().optional(),
    // The block's own instruction lines, for the reader who wants to see exactly what runs.
    commands: z.string().optional(),
    // The custom-section block this row is, which the owner may take out (POST /environment/remove names it). Absent
    // on capability and base rows, and from a sandbox that cannot remove one, so no Remove is offered there.
    block: z.string().optional(),
});
export type EnvironmentItem = z.infer<typeof EnvironmentItemSchema>;
// Takes one tool out of the environment: its approved block, its pending draft, or both.
export const EnvironmentRemoveSchema = z.object({ block: z.string() });
export type EnvironmentRemove = z.infer<typeof EnvironmentRemoveSchema>;
export const EnvironmentContentsSchema = z.object({ items: z.array(EnvironmentItemSchema) });
export type EnvironmentContents = z.infer<typeof EnvironmentContentsSchema>;

// WHAT AN OVERLAY BLOCK GIVES, AND WHETHER THE NIX PROFILE GIVES IT TOO (GET /environment/nix-coverage, 2026-12-09): the
// check `environment retire` runs before a hand-written block may leave the image for the profile. Read off the running
// container and the block's own text, never guessed: a command is listed only where the container has it now.
const nixCoveredSchema = z.object({
    name: z.string(),
    // The profile has it: a command in its bin/, a variable one of its env.d files sets.
    nix: z.boolean(),
});
export const NixBlockCoverageSchema = z.object({
    // The custom section's block name (`# ---- <name> ----`).
    block: z.string(),
    // Why the block reads as one the image must keep (a GPU stack, a system service, a vendor .deb, an app installed by
    // name), or the reason an agent recorded with `environment retire --keep`; absent for a block that could move.
    stays: z.string().optional(),
    // Whether `stays` is an agent's recorded decision rather than read off the block's text.
    kept: z.literal(true).optional(),
    // The commands the block puts in the container, where it has them now (`at`, the directory). Commands the base image
    // installs too are left out: taking the block out does not take those away.
    commands: z.array(nixCoveredSchema.extend({ at: z.string().optional() })),
    // The variables its ENV lines set, PATH aside (its directories are where `commands` were looked for).
    variables: z.array(nixCoveredSchema),
});
export type NixBlockCoverage = z.infer<typeof NixBlockCoverageSchema>;
export const NixCoverageSchema = z.object({
    // The profile now: its generation and the attributes it was built from. Absent where this sandbox has no profile.
    profile: z.object({ generation: z.number().int().positive().optional(), packages: z.array(z.string()) }).optional(),
    // Every approved custom block, in the section's order.
    blocks: z.array(NixBlockCoverageSchema),
});
export type NixCoverage = z.infer<typeof NixCoverageSchema>;
// A sandbox is four stores: /work, /history, the container, and the AI-provider credential root. A bundle carries only
// the first two (WORKSPACE_STATE_FILES here, the daemon's HISTORY_STATE_FILES); it cannot rebuild the container or credentials, so
// importing one is a report, not a claim of equivalence. Only the outbound half is here; inbound is one of arrival.ts's
// four sources.

// One export in the daemon's export directory, the artifact a bundle is, not the request that made it; every field is
// read off that file. `status` comes from its extension (.part/.tar.gz/.failed), `bytes` from its own size.
export const BundleExportSchema = z.object({
    // Finished filename: the id in every route, timestamped, marked `-with-secrets` when relevant.
    name: z.string(),
    status: z.enum(["packing", "ready", "failed"]),
    // Bytes written so far while packing; the finished size once ready.
    bytes: z.number(),
    // mtime: when packing ended for a finished bundle, when it last made progress for a live one.
    createdAt: z.number(),
    secrets: z.boolean(),
    // Why it stopped, for a failed one. Read from the .failed marker's own contents.
    error: z.string().optional(),
});
export type BundleExport = z.infer<typeof BundleExportSchema>;
export const BundleExportsSchema = z.object({ exports: z.array(BundleExportSchema) });
// POST /bundles names the export it started, which fills in as it packs.
export const BundleStartedSchema = z.object({ name: z.string() });
// POST /bundles/ticket: the short-lived credential a download navigation carries, since it cannot send a bearer header.
export const BundleTicketSchema = z.object({ ticket: z.string(), expiresAt: z.number() });
