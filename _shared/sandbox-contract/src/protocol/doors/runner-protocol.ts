import { z } from "zod";
import { NeedsActionSchema } from "../../policy/needs-action.js";
import { AgentJobsSchema, AgentWatchesSchema } from "../../schemas/agent-background.js";
import { FreshOfSchema } from "../../schemas/conversation-links.js";
import { GuardrailsSchema } from "../../schemas/guardrails.js";
import { PrivacyShieldPolicySchema } from "../../schemas/privacy.js";
import { ModelRoleSchema, RunRoleSchema } from "../../models/model-roles.js";
import { OpeningExtensionSchema } from "../../schemas/opening-extension.js";
import { CarryWholeSchema, StartFreshSchema } from "../../schemas/providers/handoff.js";
import { CredentialReachSchema } from "../../schemas/members.js";
import { ToolCeilingSchema } from "../../schemas/tool-ceiling.js";
import { LimitPolicySchema, RetryPolicySchema } from "../../schemas/turn-break.js";
import { RepoBranchSchema } from "../../schemas/shared.js";
import { TurnErrandSchema, TurnSpeakerSchema } from "../../schemas/speaker.js";
import type { PeerLink } from "../peer-dial.js";

// The runner link's edges: the /system/runners/connect handshake, boot env, and turn placement (procedures live in
// contracts/runner.contract.ts). A runner is a sandbox image in runner mode, no browser owner or tunnel, that dials its
// parent over one outbound socket authenticating in its first frame.

// Boot env for a runner container: who to dial, and the single-use pairing token to enroll with.
export const RUNNER_PARENT_URL_ENV = "RUNNER_PARENT_URL";
export const RUNNER_PAIR_TOKEN_ENV = "RUNNER_PAIR_TOKEN";

// First frame on /system/runners/connect: plain JSON, not oRPC, since a socket must prove whose it is before a typed
// link exists. Token rides the frame, never the URL.
export const RunnerHelloSchema = z.object({
    type: z.literal("runner-hello"),
    // The runner's durable token, redeemed once from the pairing over /system/runners/enroll.
    token: z.string(),
    // The daemon build the runner runs, so an old image is visible rather than mysteriously wrong.
    version: z.string(),
    // Compared against what the parent runs to report parity (outdated → rebuild action). Parity alone refuses nothing;
    // what a parent refuses a turn for is a missing guarantee (`capabilities`).
    image: z.string(),
    // The image `image` was composed from (SANDBOX_BASE_IMAGE). Parity compares this, not `image`: an overlay build's
    // tag names its own container (`intentic-sandbox-env-<slug>:<hash>`), so two sides on one base and one overlay
    // never share it. Absent on an old image, which is then compared by `image` alone.
    baseImage: z.string().optional(),
    // That base's registry digest (SANDBOX_BASE_DIGEST), when the runner's machine could read one; parity then compares
    // the exact image rather than a tag two machines may have pulled at different moments (state/sandbox-build.ts).
    baseDigest: z.string().optional(),
    channel: z.string().optional(),
    overlayHash: z.string().optional(),
    // Runner's declared settings-only sandbox.toml (definition.ts), diffed against the parent's to itemize drift;
    // absent on an old image.
    definitionToml: z.string().optional(),
    // What this build guarantees beyond the protocol's shape (RUNNER_CAPABILITIES); absent on a build from before the
    // list, which guarantees none of them.
    capabilities: z.array(z.string()).optional(),
});
export type RunnerHello = z.infer<typeof RunnerHelloSchema>;

/* WHAT A RUNNER'S BUILD GUARANTEES (2026-11-24). Parity says a runner differs from its parent; it cannot say whether the
   difference matters, and a dev build never updates its runners by itself (system/updates/runner-updates.ts). So a
   runner names the guarantees a parent places work by, and a parent refuses a turn on a runner that lacks one it needs
   (runner-dispatch.ts) instead of running it there and losing the work.
   - `sync-keeps-work`: a pull never resets away a conversation's work the parent never received (it commits it and
     carries it onto the parent's branch, or keeps the runner's own branch), a push commits what a turn left
     uncommitted, and any snapshot an older build set aside on the runner is sent home (runner-sync.ts). 2026-11-24:
     ginger-v2nz on a runner built 11-21 lost its edits to 176 files twice, each time a resume's pull reset them away,
     and only its 18 new files reached the parent.
   - `pinned-turns`: a turn dispatched with `worktreeBase` (RunnerTurn) opens on the conversation's branch as the parent
     sent it and is never rebased onto the runner's own main line, mid-turn either (runner-service.ts). A parent places
     a spawned child that starts on its parent's work only on a runner that has it: one rebasing the child's branch onto
     a main line its parent's checkout does not stand on yet would hand back the main line's newer commits as the
     child's own work, into the parent's checkout. 2026-12-08: children on omen-runner kept starting on the bare main
     line, without the work their parent had uncommitted, which a runner without this still gets.
   - `held-commands`: an offloaded line sent with `reattach` (RunnerCommandStart) outlives the socket it was sent over:
     the runner runs it to its end, keeps its frames and its tree, and serves them again from any frame (`attachCommand`)
     until the parent says it has the exit (`ackCommand`). A parent re-attaches after a dropped link only to a runner
     that has it; on one without it, a drop still ends the run. 2026-12-13: shinobi-society's runs on omen-runner died
     with every drop of a link that dropped 55 times in 8 days, and its agents took to running them at home instead.
   - `lent-sign-ins`: every sign-in the parent keeps serves this runner's turns, whichever loop runs them, read through
     the sign-ins door and the models door below. A runner without it can only run the Claude Code loop, whose credential
     is asked for turn by turn, so a parent sends it no other.
   - `lent-program-sign-ins`: so do the ones a vendor's program keeps in its home at the parent and can be handed one access
     token at a time (agent-catalog.ts signInKeptBy `lending-program`: Grok Build).
   - `parent-rules`: it runs by the parent's settings, privacy shield and guardrails (RunnerRulesSchema), sent before every
     turn; a turn whose rules it did not take is not sent. 2026-12-28: the shield and the guardrails were never sent, so
     omen's runner turned Devin away behind a shield the owner had switched off, on the answer a new sandbox starts with.
   - `member-limits`: the parent-resolved principal chain rides with the turn, and the runner enforces its tools and
     credentials rather than treating the parent's member as unrestricted. */
export const RUNNER_CAPABILITIES = [
    "sync-keeps-work",
    "pinned-turns",
    "held-commands",
    "lent-sign-ins",
    "lent-program-sign-ins",
    "turn-policy",
    "parent-rules",
    "member-limits",
] as const;
export type RunnerCapability = (typeof RUNNER_CAPABILITIES)[number];
// What a parent needs of a runner before it places a turn there.
export const RUNNER_REQUIRED_CAPABILITIES: readonly RunnerCapability[] = ["sync-keeps-work"];

// The guarantees a runner's hello names that a parent needs and it lacks. Pure.
export const missingRunnerCapabilities = (announced: readonly string[] | undefined): RunnerCapability[] =>
    RUNNER_REQUIRED_CAPABILITIES.filter((capability) => !(announced ?? []).includes(capability));

// Whether a runner's hello lacks anything this build guarantees, needed or not: its build is older than this one, which
// holds where no release or image can be compared (a sandbox built from a checkout). Pure.
export const lacksRunnerCapability = (announced: readonly string[] | undefined): boolean =>
    RUNNER_CAPABILITIES.some((capability) => !(announced ?? []).includes(capability));

// The URL a runner dials, given its parent's public URL. One builder, so `ic`, the Fly provisioner and the
// daemon route cannot disagree about where the door is (hostConnectUrl's rule).
/* HOW OFTEN THE PARENT PINGS A CONNECTED RUNNER, read by both sides of the socket. */
export const RUNNER_HEARTBEAT_MS = 30_000;

export const runnerConnectUrl = (parentUrl: string): string => `${parentUrl.replace(/^http/, "ws").replace(/\/$/, "")}/system/runners/connect`;

/* WHAT A RUNNER SAYS OF ITS OWN LINK, FOR THE MACHINE IT RUNS ON (2026-11-09). A runner can be up, its daemon answering,
   and still be no use to anyone: its socket to the parent is the whole point of it, and only the runner can see it. It
   writes this file inside its container (never on /health, which answers the public address) on every change of the
   link and once a minute, and the machine agent's keeper reads it through `docker exec` to bring back a runner whose
   link stays down while its parent answers that machine (machine: device/sandbox-rounds/runner-keeper.ts). */
export const RUNNER_LINK_PATH = "/run/intentic/runner-link.json";

export const RunnerLinkReadingSchema = z.object({
    // When this was written: a reading that stops moving is a daemon that stopped writing it.
    at: z.number(),
    // The parent's public address, which the keeper asks from the machine itself before it blames the runner.
    parent: z.string(),
    state: z.enum(["open", "connecting", "closed"]),
    // The first failure of the outage the link is in, absent while it is open or before its first attempt has failed.
    since: z.number().optional(),
    failures: z.number().optional(),
    // The parent refused this runner's enrollment (close 1008): its loop has stopped, and only re-pairing brings it back.
    revoked: z.boolean().optional(),
    // Work a restart would cut (bootstrap/working-now.ts, purpose "restart"): a held turn carries on with its parent away.
    working: z.number(),
});
export type RunnerLinkReading = z.infer<typeof RunnerLinkReadingSchema>;

// The reading the machine's keeper judges the link by (RUNNER_LINK_PATH above). Pure.
export const runnerLinkReading = (
    link: Pick<PeerLink, "state" | "outage">,
    parent: string,
    revoked: boolean,
    working: number,
    now: number,
): RunnerLinkReading => {
    const outage = link.outage();
    const reading: RunnerLinkReading = { at: now, parent, state: link.state(), working };
    if (outage !== undefined) {
        reading.since = outage.since;
        reading.failures = outage.failures;
    }
    if (revoked) {
        reading.revoked = true;
    }
    return reading;
};

// Where a runner redeems its pairing for a durable token, once, over plain HTTPS.
export const runnerEnrollUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}/system/runners/enroll`;

// The parent's git door for one repo: stock git fetch/push against its smart-HTTP git dirs, authenticated by the
// runner's own token as bearer.
export const runnerGitUrl = (parentUrl: string, repo: string): string =>
    `${parentUrl.replace(/\/$/, "")}/system/runners/git/${encodeURIComponent(repo)}`;

// A submodule of one of the parent's repositories, as the git door is asked for it: the names it goes under in each
// `.gitmodules` on the way, after its repository. No repository and no submodule has "//" in its own name.
const WITHIN = "//";
export const runnerSubmodule = (repo: string, name: string): string => `${repo}${WITHIN}${name}`;
export const submoduleWithin = (outer: string, name: string): string => (outer === "" ? name : `${outer}${WITHIN}${name}`);
export const repoAndSubmodule = (asked: string): { readonly repo: string; readonly names: readonly string[] } => {
    const [repo = "", ...names] = asked.split(WITHIN);
    return { repo, names };
};

// Where a runner's push lands; never refs/heads/agent/<id> directly since git refuses updating a checked-out ref. The
// parent advances that branch by hard-resetting its mirror worktree to this ref.
export const runnerIncomingRef = (conversationId: string): string => `refs/runner-incoming/${conversationId}`;

// Container name for a runner on its host machine; the `ic`-prefix (runner.blood SLUG_PREFIX) must match exactly, or
// updates target a container that doesn't exist.
export const runnerSlug = (name: string): string => `runner-${name}`;

// The runner id a container slug names, undefined for a slug that is not a runner's. Pure.
export const runnerIdOfSlug = (slug: string): string | undefined => (slug.startsWith("runner-") && slug.length > "runner-".length ? slug.slice("runner-".length) : undefined);

// Credential doors: a runner's turns spend the origin sandbox's model providers, never accounts of its own. The parent
// answers with the least that travels (a minted token or a route); refresh tokens never leave it.
export const runnerCredentialsUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}/system/runners/credentials`;
export const runnerCredentialRefreshUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}/system/runners/credentials/refresh`;

// Re-serves the parent's model translator to runners: subscription-routed turns dial this authenticated proxy instead
// of syncing auth files, and the parent forwards to its own loopback translator.
export const runnerTranslatorPath = "/system/runners/translator";
export const runnerTranslatorUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}${runnerTranslatorPath}`;

/* A RUNNER'S SIGN-INS ARE ITS PARENT'S (2026-12-27). Until now only the Claude Code loop could reach a runner, since its
   credential was the one thing asked of the parent; every other loop read the runner's own empty stores and was refused
   there ("Connect your Google sign-in", with seventeen connected at the parent). A runner now reads the parent's stores in
   place of its own, so each loop plans a turn there by the same code it does at home. Two doors, on the runner's bearer:
   - POST `runnerSignInsUrl`: one call of one store a runner may make (the daemon's runners/sign-ins/lent-stores.ts lists them).
   - ALL `runnerModelsUrl`/<source>/…: one model request, forwarded by the parent with the credential it keeps for that source. */
export const runnerSignInsUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}/system/runners/sign-ins`;
export const RunnerSignInCallSchema = z.object({ store: z.string().min(1), call: z.string().min(1), args: z.array(z.unknown()) });
export type RunnerSignInCall = z.infer<typeof RunnerSignInCallSchema>;
// `value` is left out where the store answered undefined.
export const RunnerSignInAnswerSchema = z.object({ value: z.unknown().optional() });
export type RunnerSignInAnswer = z.infer<typeof RunnerSignInAnswerSchema>;

// What a model request is for: one provider's subscriptions, placed per account by the parent's translator gateway
// (`translator:gemini`); the translator as it is, for an endpoint it re-serves (`translator`); or an endpoint the parent's
// owner configured (`endpoint:<id>`), which may be on the parent's own network, signed in to by its protocol's own header
// or, as Claude Code does, by one bearer (`bearer-endpoint:<id>`).
export const ENDPOINT_SOURCE = "endpoint";
export const BEARER_ENDPOINT_SOURCE = "bearer-endpoint";
export const runnerModelsPath = "/system/runners/models";
export const runnerModelsUrl = (parentUrl: string, source: string): string =>
    `${parentUrl.replace(/\/$/, "")}${runnerModelsPath}/${encodeURIComponent(source)}`;

// The fleet door: a runner's turn reading the parent's conversations (`agents ls|find|show|bundle`), since the parent holds
// every record and the runner only the turns it ran. `rest` is the fleet read's own path after `/fleet` and its query,
// and the request names the conversation it is for in RUNNER_FLEET_CONVERSATION_HEADER.
export const runnerFleetPath = "/system/runners/fleet";
export const runnerFleetUrl = (parentUrl: string, rest: string): string => `${parentUrl.replace(/\/$/, "")}${runnerFleetPath}${rest}`;
export const RUNNER_FLEET_CONVERSATION_HEADER = "x-intentic-runner-conversation";
// Set on every answer the door gives a runner it knows, so the runner tells the door's own 404 from a parent too old to
// have one.
export const RUNNER_FLEET_DOOR_HEADER = "x-intentic-runner-fleet";
// The door's refusal of a conversation the parent did not place on that runner: the runner reads its own record instead.
export const RunnerFleetNotPlacedSchema = z.object({ ok: z.literal(false), placed: z.literal(false), message: z.string() });
export type RunnerFleetNotPlaced = z.infer<typeof RunnerFleetNotPlacedSchema>;
// The fleet's writes behind the same door (2026-12-08): `agents message|resume|loop|continue` from a runner's turn are
// POSTed to `/system/runners/fleet/<write>` with the body the shell sent, and done at the parent as that conversation's
// own, the sender being the conversation the request names. A parent without them answers no door header: the runner
// does the write itself, as before.
export const RUNNER_FLEET_WRITES = ["/message", "/resume", "/loop", "/loop/stop", "/continue"] as const;
export type RunnerFleetWrite = (typeof RUNNER_FLEET_WRITES)[number];
// A runner's turn asking for its own conversation to move to the parent (2026-12-28), POSTed as those writes are: booked
// there, and done once the turn has ended. A parent without it answers no door header, and the turn is told so.
export const RUNNER_FLEET_MOVE_HERE = "/move-here";
export const RunnerMoveHereSchema = z.object({ why: z.string().trim().min(1) });
// An answer that took the parent longer than a proxy waits for a silent origin (2026-12-28: a message's wait, a move a
// person was asked about) comes over a 200 begun early: spaces, then its JSON. One whose status was not 200 says it in this
// field, which the runner takes as the answer's status; a runner without that reads the refusal over a 200.
export const HELD_STATUS_FIELD = "heldStatus";
// What the sender's own turn had taken in, as the runner running it read it, on a message or a move: URI-encoded JSON of
// RunnerSenderTurnSchema (`source` absent for a clean turn); left off when the runner has no live turn of it to read,
// which the parent takes as a turn it cannot see.
export const RUNNER_FLEET_SENDER_TURN_HEADER = "x-intentic-runner-sender-turn";
export const RunnerSenderTurnSchema = z.object({ source: z.string().optional() });
export type RunnerSenderTurn = z.infer<typeof RunnerSenderTurnSchema>;

// The subagents door (2026-11-23): a runner's turn calling one of its `subagents` tools (spawn, wait, send, cancel, …)
// for a conversation the parent placed there has it run by the parent, whose registry owns the child. POST the tool's
// arguments as JSON to `/system/runners/subagents/<tool>`, naming the conversation in RUNNER_FLEET_CONVERSATION_HEADER.
// Answered with the tool's own MCP result; refused with RunnerFleetNotPlacedSchema (404) for a conversation the parent did
// not place on that runner, or RunnerSubagentNoToolSchema (404) for a tool this parent does not run for runners.
export const runnerSubagentsPath = "/system/runners/subagents";
export const runnerSubagentsUrl = (parentUrl: string, tool: string): string =>
    `${parentUrl.replace(/\/$/, "")}${runnerSubagentsPath}/${encodeURIComponent(tool)}`;
// Set on every answer the subagents door gives a runner it knows, as RUNNER_FLEET_DOOR_HEADER is on the fleet door's.
export const RUNNER_SUBAGENTS_DOOR_HEADER = "x-intentic-runner-subagents";
export const RunnerSubagentNoToolSchema = z.object({ ok: z.literal(false), tool: z.literal(false), message: z.string() });
export type RunnerSubagentNoTool = z.infer<typeof RunnerSubagentNoToolSchema>;
// A tool's answer as the parent ran it: MCP content blocks (text, in practice), relayed to the runner's turn as they came.
export const RunnerSubagentResultSchema = z.object({
    content: z.array(z.looseObject({ type: z.string() })),
    isError: z.boolean().optional(),
});
export type RunnerSubagentResult = z.infer<typeof RunnerSubagentResultSchema>;

// The files door (2026-12-28): a runner's turn bringing over what git does not carry to it, by path: the reference shelf
// (`refs/`), the artifacts folder, files the shared workspace holds uncommitted or ignored, another conversation's
// checkout. `list` answers what a folder holds as JSON; `pack` answers a zstd tar of everything under the path, what it
// holds said in RUNNER_FILES_PACK_HEADER (URI-encoded JSON of RunnerFilesPackSchema). Read only: nothing is written here.
// Trust and refusals are the fleet door's: the runner's own bearer, for a conversation the parent placed on it.
export const runnerFilesPath = "/system/runners/files";
export const RUNNER_FILES_ASKS = ["list", "pack"] as const;
export type RunnerFilesAsk = (typeof RUNNER_FILES_ASKS)[number];
export const runnerFilesUrl = (parentUrl: string, ask: RunnerFilesAsk): string => `${parentUrl.replace(/\/$/, "")}${runnerFilesPath}/${ask}`;
// Set on every answer this door gives a runner it knows, as RUNNER_FLEET_DOOR_HEADER is on the fleet door's.
export const RUNNER_FILES_DOOR_HEADER = "x-intentic-runner-files";
export const RUNNER_FILES_PACK_HEADER = "x-intentic-runner-files-pack";
export const RunnerFilesRequestSchema = z.object({
    // Workspace-relative, or a path inside another conversation's checkout as this sandbox names it.
    path: z.string().min(1).max(4096),
    // What the runner already has under it, relative to `path`, left out of the pack; an entry stands for all it holds.
    have: z.array(z.string()).max(1_000_000).optional(),
    // False leaves a repository's own `.git` out.
    git: z.boolean().optional(),
    // A pack over this is refused with what takes the room, not sent.
    limitBytes: z.number().int().positive().optional(),
});
export type RunnerFilesRequest = z.infer<typeof RunnerFilesRequestSchema>;
export const RunnerFilesPackSchema = z.object({
    kind: z.enum(["file", "folder"]),
    files: z.number(),
    bytes: z.number(),
    // Left out of the pack, a few by name: files that hold keys by their name, and folders a tool builds or downloads.
    withheld: z.object({ count: z.number(), names: z.array(z.string()) }),
    rebuilt: z.object({ count: z.number(), names: z.array(z.string()) }),
});
export type RunnerFilesPack = z.infer<typeof RunnerFilesPackSchema>;

export const RunnerCredentialRequestSchema = z.object({
    // Provider as the turn names it (absent = claude); an open vocabulary, including endpoint/<id>.
    agent: z.string().optional(),
    account: z.string().optional(),
    model: z.string().optional(),
});
export type RunnerCredentialRequest = z.infer<typeof RunnerCredentialRequestSchema>;

// What travels back, by kind:
// oauth: a native-Claude access token minted for this turn; `account` set for a stored account, absent for the
// container-env fallback
// parent-translator: runs against the parent's translator through the proxy, the runner's own token as bearer; `provider`
// is whose subscription it spends, for the models door, which places each request on one account
// endpoint: a foreign endpoint capability the runner dials directly, with its bearer; `contextWindow` on either is its model's
// A refusal uses the same codes as local resolution, so a remote refusal reads like a local one. `trial` marked the
// retired free trial (2026-12-21): nobody sends or reads it, but the runner door may not shrink (release-doors.mjs).
export const RunnerCredentialSchema = z.union([
    z.object({ ok: z.literal(true), kind: z.literal("oauth"), accessToken: z.string(), account: z.string().optional() }),
    z.object({ ok: z.literal(true), kind: z.literal("parent-translator"), model: z.string(), provider: z.string().optional(), contextWindow: z.number().optional(), trial: z.boolean().optional() }),
    z.object({
        ok: z.literal(true),
        kind: z.literal("endpoint"),
        baseUrl: z.string(),
        authToken: z.string(),
        model: z.string(),
        contextWindow: z.number().optional(),
        trial: z.boolean().optional(),
        // (2026-12-27) The source to send its requests to instead (runnerModelsUrl), for an endpoint the parent's owner
        // configured: one on the parent's own network, or signed in to with headers, is reached only through the parent.
        source: z.string().optional(),
    }),
    z.object({
        ok: z.literal(false),
        code: z.enum(["subscription-required", "claude-reauth", "trial-unavailable"]).optional(),
        message: z.string(),
    }),
]);
export type RunnerCredential = z.infer<typeof RunnerCredentialSchema>;

export const RunnerCredentialRefreshRequestSchema = z.object({
    account: z.string().min(1),
    // Token the harness was refused with; rotation supersedes exactly that one, never a token already rotated.
    rejected: z.string().min(1),
});
export type RunnerCredentialRefreshRequest = z.infer<typeof RunnerCredentialRefreshRequestSchema>;

// Absent `accessToken` means the parent couldn't re-mint (a revoked account); the harness gives up as it would locally.
export const RunnerCredentialRefreshSchema = z.object({ accessToken: z.string().optional() });
export type RunnerCredentialRefresh = z.infer<typeof RunnerCredentialRefreshSchema>;

export const RunnerDiskRefusalSchema = z.object({
    code: z.enum(["host-rejected", "no-room"]),
    reason: z.string().min(1),
});
export type RunnerDiskRefusal = z.infer<typeof RunnerDiskRefusalSchema>;

// What a runner is, hardware-wise, and how full it is right now: what the placement picker shows and the fleet advice
// (runners/fleet-advice.ts) weighs. Re-asked on demand rather than only at connect, so the live half stays live.
export const RunnerFactsSchema = z.object({
    // Integer capacity remains readable by older schedulers. Keep fractional quotas for placement.
    cpus: z.number().int().positive(),
    logicalCpus: z.number().int().positive().optional(),
    schedulableCpus: z.number().int().positive().optional(),
    cpuQuotaCores: z.number().positive().optional(),
    agentsFit: z.number().int().nonnegative().optional(),
    memoryMb: z.number().int().positive(),
    // What work may still add to its disk (storage/disk-room.ts). On a machine that lends itself under a host reserve
    // (schemas/host-reserve.ts), the room its host leaves runners less what this runner already promised its own jobs;
    // anywhere else, free where its workspace lives, clamped by the host drive under its engine where ic tells it.
    freeDiskMb: z.number().int().nonnegative(),
    // (2026-12-08) Why it takes no work that writes its disk now (a checkout, an offload tree): its host told it to give
    // its disk back (`host-rejected`), or it has no room left for one more job (`no-room`). `reason` is one sentence for
    // the parent's people. Its parent places no such work there while it is present; it goes once the host lifts it and
    // room returns. Absent from a runner that predates it, which is then judged by `freeDiskMb` alone.
    diskRefusal: RunnerDiskRefusalSchema.optional(),
    // 0..1 over the last minute; a coarse busy signal for a picker, not a metrics feed.
    load: z.number().nonnegative(),
    // The runner's own resource budget, the figures its turn door admits by: what is free under its memory limit,
    // that limit, and (on a VM kernel with free page reporting) the free blocks Windows would have to fault back.
    // Absent from a runner that predates them, which is then sized by `memoryMb` alone (and the host's heartbeat).
    memoryFreeMb: z.number().int().nonnegative().optional(),
    memoryLimitMb: z.number().int().positive().optional(),
    memoryReportableMb: z.number().int().nonnegative().optional(),
    // Pressure stall over the last ten seconds, in percent: anything waiting for a CPU, everything waiting on memory.
    // Absent where the kernel does not report it.
    cpuPressure: z.number().nonnegative().optional(),
    memoryStall: z.number().nonnegative().optional(),
    // The GPUs a program there can use (passed through to the container), by name and memory; empty where there is none,
    // absent from a runner that predates the question. What a heavy command that needs one is placed by.
    gpus: z.array(z.object({ name: z.string(), memoryMb: z.number().int().nonnegative() })).optional(),
    // (2026-12-29) The processor its programs are built for, as Node names it (`x64`, `arm64`). Absent from a runner that
    // predates the question, which is then held back by nothing the environment says of it (schemas/hardware-needs.ts).
    processor: z.string().optional(),
    // (2026-12-15) The attributes the Nix profile its turns have on PATH was built from (`environment nix`, as its current
    // generation carries them); empty where it has none. Absent from a runner that predates the question, whose profile is
    // then unknown. Its parent places no work there automatically while it lacks one of its own (sandbox src/environment/nix/nix-runner-gap.ts).
    nixPackages: z.array(z.string()).optional(),
    // (2026-12-28) SHA-256 digest of the Nix declaration files (excluding flake.lock and keep-in-image.json) the profile's
    // current generation was built from; empty where it has no profile or no declaration provenance. Absent from a runner
    // that predates the question or could not read its profile, whose provenance is then unknown.
    nixDeclarationHash: z.string().optional(),
});
export type RunnerFacts = z.infer<typeof RunnerFactsSchema>;

// Whether a runner matches this sandbox's image, channel and approved overlay: `current`, `outdated` (gets an update
// button; also one lacking a guarantee this build has, whatever the images), or `unknown` (never connected, or a parent
// that can't name its own image). Reported, never enforced; what
// the parent does act on is a runner on an older release than its own, which it updates while idle (sandbox
// system/updates/runner-updates.ts), and a runner missing a guarantee it needs (RUNNER_CAPABILITIES), which gets no turn.
export const RunnerParitySchema = z.enum(["current", "outdated", "unknown"]);
export type RunnerParity = z.infer<typeof RunnerParitySchema>;

/* A RUNNER'S NAME FOR PEOPLE (2026-11-21). Its `id` is the handle everything else holds (its container `runner-<id>` and
   volumes, the parent's enrollment, a conversation's placement, offload settings, `ic runner remove <id>`), so it never
   changes; a person renames a runner by giving it a `label`, kept by the parent beside its enrollment. */
export const RUNNER_LABEL_MAX = 64;

// What the rename route takes: the new label, trimmed; empty clears it and the runner reads by its id again.
export const RunnerLabelSchema = z.object({ label: z.string().trim().max(RUNNER_LABEL_MAX) });
export type RunnerLabel = z.infer<typeof RunnerLabelSchema>;

// What the parent tells a runner to call itself on its machine (runnerContract.present): the name a person reads it by,
// and the parent's own name, so the machine's listing says whose runner it is with nothing else to ask.
export const RunnerPresentationSchema = z.object({ name: z.string().min(1), parentName: z.string().optional() });
export type RunnerPresentation = z.infer<typeof RunnerPresentationSchema>;

// What a runner did with the Nix declaration its parent sent (runnerContract.declareNix): its profile has every declared
// package, it is building them now, it already tried this declaration since it started and the build did not bring them,
// or its disk has no room for them (`detail` says so, and the next send asks again).
export const RunnerNixOutcomeSchema = z.object({
    state: z.enum(["current", "building", "tried", "no-room"]),
    detail: z.string().optional(),
});
export type RunnerNixOutcome = z.infer<typeof RunnerNixOutcomeSchema>;

// The name a person reads a runner by: its label, else its id. Pure.
export const runnerTitle = (runner: { readonly id: string; readonly label?: string | undefined }): string =>
    runner.label === undefined || runner.label.trim() === "" ? runner.id : runner.label;

// One runner as the owner's list shows it: enrolled state plus whatever the hub currently knows — HostSummary's shape,
// retold with parity instead of platform/scopes.
export const RunnerSummarySchema = z.object({
    id: z.string(),
    // The name a person gave it (RunnerLabelSchema); absent reads as its id (`runnerTitle`).
    label: z.string().optional(),
    // The connected device that requested it (Devices view); absent for one started by hand on a machine.
    host: z.string().optional(),
    online: z.boolean(),
    version: z.string().optional(),
    image: z.string().optional(),
    channel: z.string().optional(),
    overlayHash: z.string().optional(),
    facts: RunnerFactsSchema.optional(),
    lastSeen: z.number().optional(),
    // Computed once by the daemon (buildParity, state/sandbox-build.ts), so every surface shows the same badge.
    parity: RunnerParitySchema,
    // Where the runner's environment differs from this sandbox's, one line per difference; absent if never reported,
    // empty if they agree. A Setting line is fixable live; an overlay line needs a rebuild.
    drift: z.array(NeedsActionSchema).optional(),
});
export type RunnerSummary = z.infer<typeof RunnerSummarySchema>;
// GET /system/runners: every enrolled runner, the one list the Devices view, the placement picker and the Access tab read.
export const RunnersListSchema = z.object({ runners: z.array(RunnerSummarySchema) });
export type RunnersList = z.infer<typeof RunnersListSchema>;
// What a runner answers when it takes a definition (`applyDefinition`), and POST /system/runners/{id}/definition/sync
// relays: the settings it now runs.
export const RunnerDefinitionAppliedSchema = z.object({ settings: z.array(z.string()) });
export type RunnerDefinitionApplied = z.infer<typeof RunnerDefinitionAppliedSchema>;

// Every rule of the owner's a turn is held to that git does not carry (runnerContract.followRules), as the parent runs
// by it: an organisation's pins already applied. A rule kept in a file of its own belongs here the day it is made, or a
// runner answers it with the default of a sandbox nobody has set up.
export const RunnerRulesSchema = z.object({
    // The settings as a settings-only sandbox.toml, the one the hello declares (`definitionToml`).
    definitionToml: z.string(),
    privacy: PrivacyShieldPolicySchema,
    guardrails: GuardrailsSchema,
});
export type RunnerRules = z.infer<typeof RunnerRulesSchema>;

const CommitSchema = z.string().regex(/^[0-9a-f]{40,64}$/u);
// One repository of the parent's, and the branch its main line is on.
const MainLineSchema = z.object({
    repo: z.string().min(1),
    // "" for the workspace root itself; every other repo sits at its root-relative dir.
    dir: z.string(),
    mainBranch: z.string().min(1),
    // The submodules the parent keeps of it, each by its name (submoduleWithin for one inside another), which its git door
    // serves and takes commits for. Absent from an older parent, whose door knows of none.
    // `left`, on a conversation's pull: what its checkout on the parent holds of it, open edits included, as one commit
    // (sandbox git/gitlinks/submodule-state.ts); absent where nothing is open and nothing was before.
    submodules: z.array(z.object({ name: z.string().min(1), left: CommitSchema.optional() })).optional(),
});

// Where the parent's main lines are (runnerContract.followMainLines): every repository it has, so the runner fetches them
// between turns, before one waits on it.
export const RunnerMainLinesSchema = z.object({ repos: z.array(MainLineSchema.extend({ mainTip: CommitSchema })) });
export type RunnerMainLines = z.infer<typeof RunnerMainLinesSchema>;

// A workspace sync, narrated line by line as it happens (a first one downloads every repo). `op`: `pull` brings the
// runner's checkout current before a turn, `push` returns the branch after; `repos` is the parent's own record, since
// the runner's mirror could be stale.
export const RunnerSyncSchema = z.object({
    op: z.enum(["pull", "push"]),
    conversationId: z.string().min(1),
    branch: z.string().min(1),
    repos: z.array(
        MainLineSchema.extend({
            // A pull's: the commits the parent's main line and the turn's branch are at as it asks. A runner whose copy of
            // either already reads that commit skips its fetch; absent (an older parent, a branch not made yet), it fetches.
            mainTip: CommitSchema.optional(),
            branchTip: CommitSchema.optional(),
        }),
    ),
    // A pull's: every repository the parent has, those outside `repos` too (one the conversation has no branch in), so the
    // runner's copy lets go of any other. Absent from an older parent, whose runner then lets go of none.
    workspaceRepos: z.array(z.string().min(1)).optional(),
});
export type RunnerSync = z.infer<typeof RunnerSyncSchema>;

// A conversation's work a sync found the parent never received, and what it did with it, so the parent can say so in the
// conversation itself rather than only in its log:
// - `carried`: committed and replayed onto the parent's branch, in the checkout the next turn works in
// - `kept`: committed, but the parent's branch moved in a way it would not replay onto, so the runner's own branch stays
//   as it was (the parent's `parentTip` is set aside) and the next push brings it home
// - `rescue`: a snapshot an older build set aside on the runner, sent home under `ref` in the parent's git dir of `repo`;
//   `base` is the commit it was taken over, so `git diff base sha` is the work
export const RunnerSyncWorkSchema = z.object({
    kind: z.enum(["carried", "kept", "rescue"]),
    repo: z.string(),
    sha: z.string(),
    files: z.number().int().nonnegative(),
    base: z.string().optional(),
    parentTip: z.string().optional(),
    ref: z.string().optional(),
    at: z.number().optional(),
});
export type RunnerSyncWork = z.infer<typeof RunnerSyncWorkSchema>;

export const RunnerSyncLineSchema = z.union([
    // `work` rides a plain line, so a parent that predates it reads the text and drops the rest. So does `progress`: the
    // text is then what the sync is doing right now (how far a download is), shown while it lasts and kept nowhere; empty
    // once there is nothing to say.
    z.object({ kind: z.literal("line"), text: z.string(), work: RunnerSyncWorkSchema.optional(), progress: z.boolean().optional() }),
    z.object({
        kind: z.literal("done"),
        ok: z.boolean(),
        detail: z.string().optional(),
        // Why a pull touched nothing: the conversation's previous turn is still running on the runner, in the checkout
        // a pull would reset. The parent collects a held turn before it pulls (runner-dispatch.ts), so this is a guard.
        code: z.enum(["busy"]).optional(),
    }),
]);
export type RunnerSyncLine = z.infer<typeof RunnerSyncLineSchema>;

export const REFERENCE_SHELF_CHUNK_BYTES = 8 * 1024 * 1024;
export const REFERENCE_SHELF_FILE_MAX_BYTES = 512 * 1024 * 1024;
export const REFERENCE_SHELF_TOTAL_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export const REFERENCE_SHELF_MAX_ENTRIES = 100_000;
const ReferenceShelfPathSchema = z
    .string()
    .min(1)
    .max(4096)
    .regex(/^(?!.*(?:^|\/)\.\.?(?:\/|$))(?!.*\0)[^/]+(?:\/[^/]+)*$/);
const ReferenceShelfFileSchema = z.object({
    kind: z.literal("file"),
    path: ReferenceShelfPathSchema,
    size: z.number().int().nonnegative().max(REFERENCE_SHELF_FILE_MAX_BYTES),
    mode: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const ReferenceShelfLinkSchema = z.object({
    kind: z.literal("symlink"),
    path: ReferenceShelfPathSchema,
    target: z.string().min(1).max(4096),
});
export const ReferenceShelfEntrySchema = z.discriminatedUnion("kind", [ReferenceShelfFileSchema, ReferenceShelfLinkSchema]);
export type ReferenceShelfEntry = z.infer<typeof ReferenceShelfEntrySchema>;
export const ReferenceShelfAskSchema = z.object({ except: z.array(z.string().min(1).max(4096)).max(REFERENCE_SHELF_MAX_ENTRIES).optional() });
export const ReferenceShelfListSchema = z.object({
    entries: z.array(ReferenceShelfEntrySchema).max(REFERENCE_SHELF_MAX_ENTRIES),
    // What cannot travel, by path: a link out of the shelf, a socket, or a whole top-level entry past one of the bounds.
    skipped: z.array(ReferenceShelfPathSchema).max(REFERENCE_SHELF_MAX_ENTRIES),
});
export type ReferenceShelfList = z.infer<typeof ReferenceShelfListSchema>;
export const ReferenceShelfReadSchema = z.object({
    path: ReferenceShelfPathSchema,
    offset: z.number().int().nonnegative().max(REFERENCE_SHELF_FILE_MAX_BYTES),
    length: z.number().int().positive().max(REFERENCE_SHELF_CHUNK_BYTES),
});
export const ReferenceShelfPieceSchema = z.object({
    bytesBase64: z.string().max(Math.ceil(REFERENCE_SHELF_CHUNK_BYTES / 3) * 4 + 4),
    size: z.number().int().nonnegative().max(REFERENCE_SHELF_FILE_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const ReferenceShelfExpectedSchema = ReferenceShelfEntrySchema.nullable();
export const ReferenceShelfWriteSchema = z.object({
    transferId: z.string().min(1).max(64),
    path: ReferenceShelfPathSchema,
    offset: z.number().int().nonnegative().max(REFERENCE_SHELF_FILE_MAX_BYTES),
    bytesBase64: z.string().max(Math.ceil(REFERENCE_SHELF_CHUNK_BYTES / 3) * 4 + 4),
    end: z
        .object({
            size: z.number().int().nonnegative().max(REFERENCE_SHELF_FILE_MAX_BYTES),
            mode: z.number().int().nonnegative(),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            expected: ReferenceShelfExpectedSchema,
        })
        .optional(),
});
export const ReferenceShelfLinkWriteSchema = z.object({
    path: ReferenceShelfPathSchema,
    target: z.string().min(1).max(4096),
    expected: ReferenceShelfExpectedSchema,
});
export const ReferenceShelfRemoveSchema = z.object({ entries: z.array(ReferenceShelfEntrySchema).max(REFERENCE_SHELF_MAX_ENTRIES) });

export const RunnerPrincipalChainSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("open") }),
    z.object({ kind: z.literal("unreadable"), who: z.array(z.string()).readonly(), detail: z.string() }),
    z.object({
        kind: z.literal("limits"),
        limits: z.array(
            z.object({
                who: z.string(),
                credentials: z.union([z.literal("all"), CredentialReachSchema]),
                aiAccounts: z.union([z.literal("all"), z.array(z.string()).readonly()]),
                tools: ToolCeilingSchema.optional(),
                role: z.string().optional(),
            }),
        ).readonly(),
    }),
]);
export type RunnerPrincipalChain = z.infer<typeof RunnerPrincipalChainSchema>;

// One dispatched turn, not AgentTurnSchema: that's the browser's request full of fields the parent resolves first. This
// is the residue after resolution, plus attachments inline, since the runner has no route to the parent's attachment
// store.
export const RunnerTurnSchema = z.object({
    conversationId: z.string().min(1),
    principalChain: RunnerPrincipalChainSchema,
    branch: z.string().min(1),
    prompt: z.string(),
    provider: z.string().min(1),
    harness: z.string().min(1),
    model: z.string().optional(),
    effort: z.string().optional(),
    thinking: z.boolean().optional(),
    fast: z.boolean().optional(),
    account: z.string().optional(),
    accountPicked: z.boolean().optional(),
    sessionId: z.string().optional(),
    resumeAt: z.string().optional(),
    resume: z
        .enum([
            "auth",
            "outage",
            "offline",
            "restart",
            "stopped",
            "memory",
            "limit",
            "switched",
            "trimmed",
            "summarized",
            "carried",
            "refused",
            "door",
            "overflow",
            "inputRefused",
            "flagged",
            "continued",
            "answered",
        ])
        .optional(),
    memoryReruns: z.number().int().nonnegative().optional(),
    unseenRuns: z.array(z.string()).readonly().optional(),
    errand: TurnErrandSchema.optional(),
    speaker: TurnSpeakerSchema.optional(),
    actor: z.string().optional(),
    owner: z.object({ email: z.string(), name: z.string().optional() }).optional(),
    actsAs: z.string().optional(),
    runAs: z.string().optional(),
    extension: OpeningExtensionSchema.optional(),
    runRole: RunRoleSchema.optional(),
    job: ModelRoleSchema.optional(),
    startIn: z.string().optional(),
    checkoutPaths: z.array(z.string()).readonly().optional(),
    origin: z
        .object({
            automationId: z.string(),
            provider: z.string(),
            channelId: z.string().optional(),
            threadId: z.string().optional(),
            author: z.string().optional(),
        })
        .optional(),
    freshOf: FreshOfSchema.optional(),
    fromBranch: RepoBranchSchema.optional(),
    forkOf: z.object({ conversationId: z.string(), keep: z.number().int().nonnegative(), files: z.enum(["then", "now"]) }).optional(),
    startFresh: StartFreshSchema.optional(),
    carryWhole: CarryWholeSchema.optional(),
    unattended: z.boolean().optional(),
    safeguardFallback: z.boolean().optional(),
    outsideWake: z.string().min(1).optional(),
    permissionMode: z.enum(["default", "plan", "bypassPermissions"]).optional(),
    allowedTools: z.array(z.string().min(1)).optional(),
    editorContext: z
        .object({
            file: z.string().min(1),
            startLine: z.number().int().min(1).optional(),
            endLine: z.number().int().min(1).optional(),
            selection: z.string().max(20_000).optional(),
        })
        .optional(),
    postures: z
        .object({
            limit: LimitPolicySchema.optional(),
            stopped: RetryPolicySchema.optional(),
            autoLand: z.boolean().optional(),
            avoidAccounts: z.array(z.string()).readonly().optional(),
        })
        .optional(),
    due: z.object({ at: z.number(), latestAt: z.number() }).optional(),
    mentions: z.array(z.string().min(1)).optional(),
    // Base64 since frames are JSON and attachment count is capped; `path` is the workspace-relative path the prompt
    // already names.
    attachments: z.array(z.object({ path: z.string().min(1), bytesBase64: z.string() })).optional(),
    // What the sandbox tells a spawned child with its brief (the "You are a subagent" note), written by the parent: the
    // runner holds no record of the child, its siblings or where its work lands, so a child placed there went without
    // one (shinobi-society, 2026-11-21). A runner older than this field ignores it. A TurnNote (events/transcript.ts),
    // spelled out here: importing that module from this one closes a load cycle through schemas/agent.ts. On a turn of no
    // child, since 2026-12-30, what its reader answered with no message (the parent's left-open/answered-note.ts).
    childNote: z.object({ title: z.string(), text: z.string() }).optional(),
    // The JSON Schema a spawned child's parent asked its result in (the spawn's `schema`), on every turn of such a child,
    // written by the parent: the runner holds no record of the child to mount its `result` tool from, so the four
    // children placed on a runner with one before this field went without the tool (2026-12-08). The runner hands the
    // tool's calls back to the parent, where the record is. A runner older than this field ignores it, as before.
    resultSchema: z.record(z.string(), z.json()).optional(),
    // How deep the conversation sits under the spawns above it, written by the parent for a spawned child on every turn of
    // it. The runner holds no record of the child, so before this field its turn ran there as one nobody spawned: offered
    // a fan-out, a watch and the page tools, told a person reads along, and named by a model call of its own (2026-12-28).
    // Absent for a conversation nobody spawned. A runner older than this field ignores it, as before.
    spawnDepth: z.number().int().positive().optional(),
    // Where the turn opens, per repo, pinned: the commit of the parent's checkout a spawned child's branch sits on,
    // written by the parent, which keeps that branch on its parent's newest work before each turn. The runner opens the
    // turn on the branch as it came and rebases nothing (`pinned-turns`). A runner older than this field ignores it and
    // rebases onto its main line, so the parent sends it only to a runner that names `pinned-turns`. A RepoBase
    // (schemas/agent.ts), spelled out for the same load cycle as `childNote`.
    worktreeBase: z.array(z.object({ repo: z.string(), base: z.string().min(1) })).optional(),
    // Whether the runner relays the turn's `spend` frames (events/agent-events.ts), which the parent books a turn cut
    // short by; set by a parent that reads them. A parent older than this field cannot read the frame and is sent none;
    // a runner older than it ignores it and sends none, as before.
    relaySpend: z.boolean().optional(),
    // A person was told memory is short and pressed to send it all the same: the runner's own memory door, which is the one
    // that judges a turn placed there, lets it through. A runner older than this field ignores it and may ask again.
    pressed: z.literal(true).optional(),
});
export type RunnerTurn = z.infer<typeof RunnerTurnSchema>;

// A turn the runner holds for a conversation, which outlives the socket it was dispatched over: the runner runs it to
// its end whoever is listening, and keeps every frame it produced until the parent has collected the turn's branch, so a
// `finished` one is always one the parent has not collected yet (a restart, a wait that ran out). `events` counts those
// frames; a parent that saw N of them re-attaches with `after: N` and misses nothing.
export const RunnerHeldTurnSchema = z.object({
    state: z.enum(["none", "live", "finished"]),
    events: z.number().int().nonnegative(),
    // How many the parent last said it has (runnerContract.ackTurn): where a parent that lost its own count, a restart,
    // reads on from without repeating what it already drew.
    acked: z.number().int().nonnegative(),
});
export type RunnerHeldTurn = z.infer<typeof RunnerHeldTurnSchema>;

export const RunnerAttachSchema = z.object({
    conversationId: z.string().min(1),
    // How many of the turn's frames the parent already has; the replay starts with the next one.
    after: z.number().int().nonnegative(),
});
export type RunnerAttach = z.infer<typeof RunnerAttachSchema>;

// OFFLOADED COMMANDS: one shell line the parent hands a runner instead of running it itself (settings `offload`). The
// code travels as a snapshot commit of the parent's working tree, uncommitted and untracked work included, parked under
// this ref in the repo's git dir for the runner to fetch through the git door, and deleted once the run ends.
export const OFFLOAD_REF_PREFIX = "refs/intentic-offload/";
export const offloadRef = (runId: string): string => `${OFFLOAD_REF_PREFIX}${runId}`;
const OffloadRunIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{7,63}$/u);
const EnvNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u);
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

// A path an offloaded line makes that its caller needs back besides edits: a binary it built, a picture it rendered.
// Repo-relative, ignored paths included (`target/debug/integra`), or absolute under /tmp; a directory brings back every
// file under it. Never anywhere else on the runner, and never out of the repo by `..`.
export const OffloadOutputPathSchema = z
    .string()
    .min(1)
    .max(1024)
    .refine((path) => !path.split("/").includes(".."), "must not climb out by ..")
    .refine((path) => !path.startsWith("/") || path.startsWith("/tmp/"), "an absolute output must be under /tmp/");
export const isTmpOutput = (path: string): boolean => path.startsWith("/tmp/");

export const RunnerCommandSchema = z.object({
    runId: OffloadRunIdSchema,
    // The repo id the git door serves (a /history/gits entry: `root` for the workspace itself).
    repo: z.string().min(1),
    // The snapshot commit's ref in that repo, always under OFFLOAD_REF_PREFIX.
    ref: z.string().startsWith(OFFLOAD_REF_PREFIX),
    // Where in the repo the line runs, repo-relative; "" is the repo root.
    cwd: z.string().refine((path) => !path.startsWith("/") && !path.split("/").includes(".."), "must stay inside the repo"),
    command: z.string().min(1).max(64_000),
    // Values set for the line, beside the runner's own environment. Never a secret: a line that needs one runs here.
    env: z.record(EnvNameSchema, z.string()).default({}),
    // Variables the line writes a file to (a report path): the runner points each at a scratch file and hands the file
    // back with the exit.
    exports: z.array(EnvNameSchema).max(8).default([]),
    // Paths the line makes that come back whole, as `file` frames before the exit (OffloadOutputPathSchema).
    outputs: z.array(OffloadOutputPathSchema).max(16).default([]),
    // What the caller already holds at an output path (a directory's files by their own paths), by sha256: a file the
    // same byte for byte is said, not sent.
    have: z.record(z.string(), Sha256Schema).default({}),
    // The heavy-command rule it matched here, named in the runner's own output and queue.
    label: z.string().min(1).max(80),
    // How big the tree this kind of line runs in grew on its last runs (as the parent measured them), checkout and
    // build outputs together. A runner without that much disk above its floor makes no new tree for it: it reuses a warm
    // one, or refuses with `ran: false` so the line runs on the parent (runners/offload/offload-trees.ts).
    diskMb: z.number().int().nonnegative().optional(),
    timeoutMs: z
        .number()
        .int()
        .positive()
        .max(6 * 60 * 60_000)
        .optional(),
});
export type RunnerCommand = z.infer<typeof RunnerCommandSchema>;

// The line as the parent sends it to run (runnerContract.runCommand). `reattach`: the parent picks the run back up after
// a dropped link (`attachCommand`) and says once it has the exit (`ackCommand`), so the runner keeps the run's frames
// and its tree until then; sent only to a runner whose hello names `held-commands`. Without it the run's tree is let go
// as its exit is sent, and a run whose stream dies before that is stopped, since nobody will read it again.
export const RunnerCommandStartSchema = RunnerCommandSchema.extend({ reattach: z.boolean().optional() });
export type RunnerCommandStart = z.infer<typeof RunnerCommandStartSchema>;

// Where a parent reads a held run on from (attachCommand).
export const RunnerCommandAttachSchema = z.object({
    runId: OffloadRunIdSchema,
    // How many of the run's frames the parent already has; the replay starts with the next one.
    after: z.number().int().nonnegative(),
});
export type RunnerCommandAttach = z.infer<typeof RunnerCommandAttachSchema>;

// One output file coming back, in pieces sent in order: each `data` is one gzip member of the next bytes, base64, and
// the last piece carries `end` with the whole file's size, mode and sha256, which the caller checks before it puts the
// file in place. `same` instead of data says the caller already holds it byte for byte.
export const RunnerFileFrameSchema = z.object({
    kind: z.literal("file"),
    path: z.string().min(1),
    data: z.string().optional(),
    end: z.object({ size: z.number().int().nonnegative(), mode: z.number().int().nonnegative(), sha256: Sha256Schema }).optional(),
    same: z.boolean().optional(),
});
export type RunnerFileFrame = z.infer<typeof RunnerFileFrameSchema>;

// What a running command streams back: narration of the runner's own steps (fetch, install, queue), the line's output
// as it comes, the output files asked for, and last its end: the exit, every file it changed as a binary git patch
// against the snapshot, and the exported files, base64.
export const RunnerCommandFrameSchema = z.union([
    z.object({
        kind: z.literal("status"),
        text: z.string(),
        // On the one frame a runner sends for frames it had to let go (held-commands.ts): how many it stands for, which
        // a parent counting frames to read on from after a drop counts it as.
        skipped: z.number().int().positive().optional(),
    }),
    z.object({ kind: z.literal("output"), stream: z.enum(["stdout", "stderr"]), text: z.string() }),
    RunnerFileFrameSchema,
    z.object({
        kind: z.literal("exit"),
        code: z.number().int(),
        signal: z.string().optional(),
        // Why the run did not end on its own: stopped, timed out, or never started (a fetch or install that failed).
        failure: z.string().optional(),
        // False when the line never started there, which sends it back to run on the parent.
        ran: z.boolean().default(true),
        patchBase64: z.string().optional(),
        files: z.record(EnvNameSchema, z.string()).default({}),
        // How heavy the line was there, for the parent to place its next run by: the most
        // memory everything it started held at once, and how long it ran. Absent where the runner could not measure.
        peakMemoryMb: z.number().int().nonnegative().optional(),
        durationMs: z.number().int().nonnegative().optional(),
        // How much disk the tree the line ran in takes after it, checkout and build outputs together: what another
        // tree of the same work would grow to. Absent where the runner could not measure it in time.
        treeDiskMb: z.number().int().nonnegative().optional(),
        // Outputs asked for that the line never made, and ones too big to bring back.
        missing: z.array(z.string()).optional(),
        tooBig: z.array(z.string()).optional(),
    }),
]);
export type RunnerCommandFrame = z.infer<typeof RunnerCommandFrameSchema>;

// Where a conversation runs, fixed on its first turn like `isolated` placement: later turns follow the registry, not
// the sender. `runner` implies isolation since a remote conversation is branch-anchored; absent means local.
export const AgentPlacementSchema = z.union([z.object({ kind: z.literal("local") }), z.object({ kind: z.literal("runner"), id: z.string().min(1) })]);
export type AgentPlacement = z.infer<typeof AgentPlacementSchema>;

// LIVE VIEWS OF A RUNNER CONVERSATION (2026-11-23). A runner's conversations keep their background jobs and armed watches
// in the runner's own actors, and its browsers and desktop are the runner's, so the parent's card would show none of them.
// The runner's `feed` door is the stream the parent opens each time the runner connects: one `cards` frame for every
// conversation it holds jobs or watches for at once, then a `card` frame whenever one changes, and a `changed` frame when
// its browser windows or its desktop do, for the parent to re-read and announce to its editors. The shapes are the
// card's own (AgentSummary `jobs`, `watches`), so the parent shows them as it shows its own.
export const RunnerFeedCardSchema = z.object({
    conversationId: z.string().min(1),
    // AgentSummary `jobs` and `watches`, whole: an empty list once the last one ends.
    jobs: AgentJobsSchema.unwrap(),
    watches: AgentWatchesSchema.unwrap(),
});
export type RunnerFeedCard = z.infer<typeof RunnerFeedCardSchema>;
export const RunnerFeedFrameSchema = z.union([
    z.object({ kind: z.literal("cards"), cards: z.array(RunnerFeedCardSchema) }),
    z.object({ kind: z.literal("card"), card: RunnerFeedCardSchema }),
    z.object({ kind: z.literal("changed"), domain: z.enum(["browsers", "desktop"]) }),
]);
export type RunnerFeedFrame = z.infer<typeof RunnerFeedFrameSchema>;

// What a stop on a runner conversation's card did there: false when there was nothing left to stop.
export const RunnerStoppedSchema = z.object({ stopped: z.boolean() });

// Which of the parent's people's views a revocation ends on the runner: one member's, or (absent) everyone's.
export const RunnerRevokeSchema = z.object({ member: z.string().optional() });
