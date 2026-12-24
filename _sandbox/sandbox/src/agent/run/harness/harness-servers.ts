import { join } from "node:path";
import { CAPABILITY_KIND_TRAITS, isKindOf, type PeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { McpSdkServerConfigWithInstance, McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { type AgentTurn, profileOf } from "@intentic/sandbox-contract/schemas/agent";
import { isCardSecretName } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CredentialGateKind } from "@intentic/sandbox-contract/schemas/secrets";
import { ownWorktree, type TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import { type AccountsServerFactory, accountsServer } from "../../../browser/tools/accounts-tools.js";
import { ANONYMOUS_BROWSER_SERVER, type BrowserTurnTools } from "../../../browser/tools/browser-tools.js";
import { fetchEmailCode } from "../../../browser/tools/email-codes.js";
import { secretsServer } from "../../../browser/tools/secrets-tools.js";
import { sandboxDesktopTypist } from "../../../desktop/desktop-secret-typing.js";
import type { Services } from "../../../composition.js";
import { createDiagnosticsServer } from "../../../logs/diagnostics-tools.js";
import { audioDevicesOf, createAudioServer } from "../../../hosts/audio/audio-tools.js";
import { cameraDevicesOf, createCameraServer } from "../../../hosts/camera/camera-tools.js";
import { createBlocksServer } from "../../../blocks/blocks-tools.js";
import { principalsOf } from "../../../access/principal-chain.js";
import { phoneReadersOf } from "../../../phones/rules/phone-reach.js";
import { createPhonesServer } from "../../../phones/rules/phone-rules-tools.js";
import { mayDelegate, type TurnRole } from "../../../roles/roles.js";
import { gateTargetOf } from "../../../secrets/credential-gates.js";
import { createDepsServer } from "../../../workspace/deps/deps-tools.js";
import type { TurnContext } from "../../providers/adapter.js";
import type { TurnTools } from "../../providers/agent-request.js";
import { type SubagentToolsWrap, subagentWaitServer } from "../../subagents/waiting/subagent-wait.js";
import { childResultDoor } from "../../subagents/child-records.js";
import { dispatchedResultDoor } from "../../../runners/held-turns/dispatched-child-notes.js";
import { ownLaneOf, parentLaneOf } from "../../subagents/child-spec.js";
import { fanoutTools } from "../../subagents/workflows/script-run-tools.js";
import { parentSubagentsWrap } from "../../subagents/waiting/parent-forward.js";
import type { SecretAccess, SecretLane, SecretTarget } from "../../../secrets/secret-access.js";
import { watchServer } from "../../verification/watch-server.js";
import { toolLoadingOf } from "../../../engines/tool-loading.js";
import type { WatchPlacement } from "../../verification/watchers.js";
import { opt } from "../../../opt.js";
import { profileSettings } from "../decide/harness-profile.js";
import { drawsNatively } from "@intentic/sandbox-contract/models/agent-catalog";
import { conversationJobSeeds, startDaemonJob } from "../../tools/jobs/daemon/daemon-jobs.js";
import { picturesReadyNow } from "../images/image-backends.js";
import { createImagesServer } from "../images/images-tools.js";
import { turnResultCharsOf } from "../decide/profile-loop.js";

// The daemon's own servers a harness turn mounts in-process, the secret seam behind them, and the accounts tools. Each is
// withheld where the role's powers or the turn's own facts say it would reach past them.

// What the servers and the secret seam read of the daemon.
export type HarnessServersDeps = Pick<
    Services,
    | "accountSignInUrls"
    | "agents"
    | "audio"
    | "blocks"
    | "camera"
    | "cameraSnapshots"
    | "capabilities"
    | "cards"
    | "config"
    | "conversations"
    | "credentialGate"
    | "deviceSecrets"
    | "gatewayHeld"
    | "hostGuardGate"
    | "hostHub"
    | "keyringLink"
    | "keyringNeeds"
    | "listening"
    | "programGuardFor"
    | "secretTickets"
    | "watching"
    | "dependencies"
    | "drawPicture"
    | "logger"
    | "members"
    | "needs"
    | "openBrowserAccount"
    | "ownerEmail"
    | "phoneRules"
    | "secretRegistry"
    | "secretUses"
    | "usage"
    | "workspace"
    // Filled only on a runner (runners/runners-slice.ts), whose children tools go to its parent.
    | "runnerParent"
> &
    // A live purchase card's details (secrets/cards/card-secrets.ts); absent where nothing holds one.
    Partial<Pick<Services, "cardSecrets">>;

// Secret names grouped by the credential they belong to, so a command naming two secrets of one credential is one
// decision, and different subjects are asked one after another rather than batched onto one card.
const subjectsOf = (names: readonly string[]): Map<string, { readonly kind: CredentialGateKind; readonly names: string[] }> => {
    const bySubject = new Map<string, { readonly kind: CredentialGateKind; readonly names: string[] }>();
    for (const name of names) {
        const { subject, kind } = gateTargetOf(name);
        const entry = bySubject.get(subject);
        if (entry === undefined) {
            bySubject.set(subject, { kind, names: [name] });
            continue;
        }
        entry.names.push(name);
    }
    return bySubject;
};

// Where a lane puts a value, in the words a refusal uses.
const LANE_PLACE = { shell: "command", code: "script", browser: "page", device: "window", desktop: "window", mcp: "call to an MCP server" } as const satisfies Readonly<
    Record<SecretLane, string>
>;

// A purchase card's details go only to the merchant's checkout page, for the conversation the owner approved the purchase
// in, while the card is live (secrets/cards/card-secrets.ts); that approval stands for every gate after, so they are not
// asked again. The names left for them, or why the card's may not go.
const cardRelease = (
    deps: HarnessServersDeps,
    asked: readonly string[],
    lane: SecretLane,
    target: SecretTarget,
    conversationId: string | undefined,
): { readonly names: readonly string[] } | { readonly refusal: string } => {
    const cards = asked.some(isCardSecretName) ? deps.cardSecrets : undefined;
    if (cards === undefined) {
        return { names: asked };
    }
    const carded = asked.filter((name) => cards.isCard(name));
    const refusal = cards.refusal(carded, lane, target, conversationId);
    return refusal === undefined ? { names: asked.filter((name) => !carded.includes(name)) } : { refusal };
};

// The one object behind every secret seam this turn gets: the named registry, the use ledger its exits feed (a write
// that must never fail or slow the tool call that spent the secret), and the two gates bound to this turn: where the
// values may go, asked first since a use sent nowhere needs nobody's release, then who must release them. A name only a
// keyring on the owner's computers holds is fetched from there, for this turn's conversation, once both gates said yes.
// Only the conversation is read of the turn, so the MCP door builds the same seam for one call it forwards
// (capabilities/mcp-oauth/mcp-remote.ts) from the conversation the turn's bearer names.
export const turnSecretAccess = (deps: HarnessServersDeps, input: Pick<AgentTurn, "conversationId">, signal: AbortSignal): SecretAccess => ({
    list: deps.secretRegistry,
    device: {
        held: async () => (await deps.deviceSecrets.held()).map(({ machine, pointer }) => ({ name: pointer.name, machine })),
        fetch: (name, lane, detail) => deps.deviceSecrets.fetch({ name, lane, detail, conversationId: input.conversationId, signal }),
    },
    used: (use) => {
        void deps.secretUses
            .record({ ...use, at: Date.now() })
            .catch((error: unknown) => deps.logger.warn({ err: error, secret: use.name }, "secret use record failed"));
    },
    release: async (asked, lane, detail, target) => {
        const carded = cardRelease(deps, asked, lane, target, input.conversationId);
        if ("refusal" in carded) {
            return carded;
        }
        const { names } = carded;
        if (names.length === 0) {
            return { ok: true };
        }
        // A credential the gateway holds is never resolved into a value at any exit: the request goes to the gateway.
        for (const name of names) {
            const held = await deps.gatewayHeld(name);
            if (held !== undefined) {
                const vars = held.vars.map((variable) => `\`$${variable}\``).join(", ");
                return {
                    refusal:
                        `"${name}" is held by the sandbox's credential gateway, so it is never put into a ${LANE_PLACE[lane]}. ` +
                        `Send the request to ${vars.length > 0 ? vars : `the variables its skill names`} instead, with its token variable as it is: the gateway attaches the credential.`,
                };
            }
        }
        const sent = await deps.hostGuardGate.check({
            names,
            target,
            conversationId: input.conversationId,
            signal,
        });
        if (!sent.allow) {
            return { refusal: sent.reason };
        }
        const approvedBy: Record<string, string> = {};
        // Whoever let it go off its list answers for the use, unless a named approver releases it below.
        if (sent.approvedBy !== undefined) {
            for (const name of names) {
                approvedBy[name] = sent.approvedBy;
            }
        }
        for (const [subject, { kind, names: covered }] of subjectsOf(names)) {
            const verdict = await deps.credentialGate.check({
                subject,
                kind,
                lane,
                detail,
                conversationId: input.conversationId,
                signal,
            });
            if (!verdict.allow) {
                return { refusal: verdict.reason };
            }
            if (verdict.approvedBy !== undefined) {
                for (const name of covered) {
                    approvedBy[name] = verdict.approvedBy;
                }
            }
        }
        return Object.keys(approvedBy).length > 0 ? { ok: true, approvedBy } : { ok: true };
    },
});

// What the secret typist reads of the turn: the places it may type into are exactly the ones the turn mounted.
export interface TypistTurn {
    readonly browser: BrowserTurnTools;
    // Whether the sandbox's own desktop is mounted (TurnRemoteTools.desktop).
    readonly desktop: boolean;
    // The role's narrowed capability manifest: its device and webext cards are the computers and owner's browsers
    // the turn mounted (peerToolsOf), so the typist reaches no other.
    readonly granted: readonly Capability[];
    readonly secrets: SecretAccess;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

// The peers a secret can be typed into: a computer and the owner's own browser (a phone has no typist).
const TYPED_PEERS = ["device", "webext"] as const satisfies readonly PeerKind[];

const cardsOf = (granted: readonly Capability[], kind: (typeof TYPED_PEERS)[number]): readonly string[] =>
    granted.filter((capability) => capability.kind === kind).map((capability) => capability.id);

// The exit for stored secrets into a focused field or window: a sandbox browser's page (scoped to exactly the turn's
// own browser list), the sandbox's desktop, the owner's computers and their own browsers, each only where mounted.
const typistServer = (deps: HarnessServersDeps, turn: TypistTurn): McpSdkServerConfigWithInstance => {
    const { browser } = turn;
    // The credential-free browser is the `browser` server's default owner where its port was reserved (browser-tools.ts).
    const anonymous = browser.ports[ANONYMOUS_BROWSER_SERVER] !== undefined;
    const accounts = anonymous ? { ...browser.accounts, [ANONYMOUS_BROWSER_SERVER]: ANONYMOUS_BROWSER_SERVER } : browser.accounts;
    return secretsServer({
        secrets: turn.secrets,
        accounts,
        devices: cardsOf(turn.granted, "device"),
        keyrings: { link: deps.keyringLink, listed: () => deps.deviceSecrets.listed(), programGuardFor: deps.programGuardFor },
        needs: (need) => deps.keyringNeeds.request(need),
        ...opt("desktop", turn.desktop ? sandboxDesktopTypist() : undefined),
        ownBrowsers: cardsOf(turn.granted, "webext"),
        tickets: deps.secretTickets,
        ...opt("conversationId", turn.conversationId),
        signal: turn.signal,
    });
};

// A whole-workspace jail is no fence on folders (turn-sandbox.ts WholeJail): its watch is placed as an unfenced turn's.
const placementFor = (plan: TurnPlacement["plan"]): WatchPlacement => {
    const fence = plan.fence?.whole === undefined ? plan.fence : undefined;
    return { worktree: plan.worktree, fenced: fence !== undefined, ...opt("fence", fence?.folders) };
};

const watchPlacementOf = (isolation: TurnPlacement | undefined): { readonly placement?: WatchPlacement } =>
    !ownWorktree(isolation) ? {} : { placement: placementFor(isolation.plan) };

// The condition watch: the agent names an outside check command the daemon polls, waking the conversation when it exits
// 0; a replacement for hand-rolled sleep loops, which can't fire once the turn's process is gone.
const conditionWatchServer = (
    deps: HarnessServersDeps,
    conversationId: string,
    input: AgentTurn,
    context: TurnContext,
    checks: boolean,
): McpSdkServerConfigWithInstance =>
    watchServer({
        checks,
        conversations: deps.conversations,
        conversationId,
        cwd: context.localCwd,
        // The base's role-filtered env: a check must not run with a credential the card withheld.
        env: context.base.tools.cliEnv ?? {},
        // A check's /work must be this conversation's tree, fence and all.
        ...watchPlacementOf(context.base.spec.isolation),
        profile: profileOf(input),
        loading: toolLoadingOf(context.toolHotSet, context.harnessProfile),
    });

// Dependency readiness asked of the main checkout: an isolated turn reads the main tree's dependencies through its own
// layer, so /work's answer is the turn's answer until the turn installs something itself. The worktree is named for
// what only it holds: a project the conversation's branch created, and where an install of its own would write.
const dependencyServer = (deps: HarnessServersDeps, input: AgentTurn, context: TurnContext, role: TurnRole): McpSdkServerConfigWithInstance => {
    const title = input.conversationId === undefined ? input.title : deps.agents.entry(input.conversationId)?.social.title?.text;
    return createDepsServer({
        dependencies: deps.dependencies,
        canInstall: role.powers.files === "write" && role.powers.shell,
        origin: { kind: "request", ...opt("conversationId", input.conversationId), ...opt("title", title) },
        worktree: ownWorktree(context.base.spec.isolation) ? context.base.spec.isolation.plan.worktree : undefined,
        signal: context.base.signal,
    });
};

// Each daemon server a turn may get, with the decision whether it gets it: one place for every loop that mounts them, the
// Claude Code loop in-process (harnessServers below) and every other runtime through the MCP door (daemon-servers.ts),
// so a role's powers withhold the same server whichever runtime serves the turn. Undefined is withheld.
export interface DaemonServerTurn {
    readonly input: AgentTurn;
    readonly context: TurnContext;
    readonly role: TurnRole;
}

// The secret typist: only when this turn has somewhere to type (a browser, the desktop, a computer or the owner's own
// browser); those places themselves ride the turn's remote mounts.
export const secretsServerFor = (deps: HarnessServersDeps, turn: TypistTurn): McpSdkServerConfigWithInstance | undefined =>
    turn.browser.servers.length > 0 || turn.desktop || turn.granted.some((capability) => isKindOf(capability, TYPED_PEERS))
        ? typistServer(deps, turn)
        : undefined;

// What the turn's harness profile says of the daemon's own servers (contract models/harness/harness-profile.ts): one that offers
// the core tools alone (the lean one) mounts none that is a convenience over the shell (dependency readiness, the
// daemon's records, the terminal hand-off), and one without orchestration none that serves a watcher (a watch, pages).
// A budget, said here once for both loops' mounts; what a role may reach is still its powers' to say.
const coreToolsOnly = (context: Pick<TurnContext, "harnessProfile">): boolean => profileSettings(context.harnessProfile).tools === "core";
const orchestrates = (context: Pick<TurnContext, "harnessProfile">): boolean => profileSettings(context.harnessProfile).orchestration;

// A turn of a conversation another one spawned (TurnSpec.spawnDepth). Nobody watches it and its parent waits on its end,
// so what serves only a watcher is not offered it: pages drawn in the chat, and a watch that wakes it after its turn. Nor
// is what stays with a conversation nobody spawned, even where the child may still spawn helpers of its own: a scripted
// fan-out (the fan-out tools) and a hand-off to another sandbox (`delegate`), 2026-11-30.
const spawnedTurn = (context: Pick<TurnContext, "base">): boolean => (context.base.spec.spawnDepth ?? 0) > 0;

// The `subagents` server's tools without `delegate`, for a spawned child's turn.
const withoutDelegate =
    (wrap: SubagentToolsWrap): SubagentToolsWrap =>
    (tools, waitOn) =>
        wrap(
            tools.filter((tool) => tool.name !== "delegate"),
            waitOn,
        );

// `wait` parks until a child of this turn settles, `keep` leaves a background command running for the person, `stop` ends one by either of its ids, and
// `spawn` (same server) starts a full agent on any connected provider; `wait`, `keep` and `stop` are always offered, the rest
// withheld without the delegate shelf and full agency, and the fan-out tools and `delegate` from a spawned child.
// On a runner, the tools that touch children are run by the parent for a conversation it placed here
// (agent/subagents/waiting/parent-forward.ts); the same tools are offered either way.
export const subagentsServerFor = (deps: HarnessServersDeps, { input, context, role }: DaemonServerTurn): McpSdkServerConfigWithInstance => {
    const conversationId = context.base.spec.conversationId;
    const logsDir = join(deps.config.historyRoot, "logs");
    const spawned = spawnedTurn(context);
    const toParent = parentSubagentsWrap(deps, { conversationId, signal: context.base.signal, logsDir, cwd: context.localCwd });
    return subagentWaitServer(
        {
            conversationId,
            logsDir,
            conversations: deps.conversations,
            signal: context.base.signal,
            ...opt("children", context.children !== undefined && mayDelegate(role) ? context.children : undefined),
            ...opt("extraTools", context.workflows !== undefined && mayDelegate(role) && !spawned ? fanoutTools(context.workflows, context.base.signal) : undefined),
            // A spawned child its parent gave a result schema hands its value back here, whatever its role's shelves. On a
            // runner, the schema came with the turn and the parent takes the value (parent-forward.ts).
            ...opt("result", childResultDoor(deps, conversationId) ?? dispatchedResultDoor(deps.conversations, conversationId)),
            loading: toolLoadingOf(context.toolHotSet, context.harnessProfile),
            // A small window's CLI saves off a smaller answer than the default one (profile-loop.ts turnResultCharsOf).
            ...opt("resultChars", turnResultCharsOf(context.base.spec)),
            // What a child naming no provider or model runs on, as the spawn's words name it.
            lane: conversationId === undefined ? ownLaneOf(input) : parentLaneOf(deps.agents, conversationId, ownLaneOf(input)),
            // The words a spawn's `quoteTask` hands each child as they were written.
            task: input.prompt,
        },
        spawned ? withoutDelegate(toParent) : toParent,
    );
};

// Whether the `ui` server carries the page tools beside `ask`: where the owner leaves them on (settings `chatPages`), for
// a turn somebody may watch. One answer for both loops' mounts and the guidance that names the tools.
export const pagesOffered = (chatPages: boolean, context: Pick<TurnContext, "base" | "harnessProfile">): boolean =>
    chatPages && !spawnedTurn(context) && orchestrates(context);

// Withheld without shell power, a conversation to wake, or anybody to watch it wake; and from a profile without
// orchestration, whose turn ends when its work does.
// Whether a conversation may set itself a time with no commands to its name: not one that works only as a bot, whose words
// are whoever writes to it from outside, and who would be setting turns going on the owner's allowance.
const wakesItself = (deps: Pick<HarnessServersDeps, "agents">, conversationId: string): boolean => {
    const { people, services } = principalsOf((id) => deps.agents.entry(id), conversationId);
    return people.length > 0 || services.length === 0;
};

export const watchServerFor = (deps: HarnessServersDeps, { input, context, role }: DaemonServerTurn): McpSdkServerConfigWithInstance | undefined =>
    input.conversationId !== undefined &&
    !spawnedTurn(context) &&
    orchestrates(context) &&
    (role.powers.shell || wakesItself(deps, input.conversationId))
        ? conditionWatchServer(deps, input.conversationId, input, context, role.powers.shell)
        : undefined;

// Withheld from a core-tools turn, which installs from its shell like any other command.
export const depsServerFor = (deps: HarnessServersDeps, { input, context, role }: DaemonServerTurn): McpSdkServerConfigWithInstance | undefined =>
    coreToolsOnly(context) ? undefined : dependencyServer(deps, input, context, role);

// The daemon's own records, read-only; gated on `files` rather than its own power, and withheld from a `none` card and
// from a core-tools turn, which has the `diagnostics` CLI.
export const diagnosticsServerFor = (deps: HarnessServersDeps, { role, context }: DaemonServerTurn): McpSdkServerConfigWithInstance | undefined =>
    role.powers.files === "none" || coreToolsOnly(context) ? undefined : createDiagnosticsServer({ historyRoot: deps.config.historyRoot, usage: deps.usage });

// The owner's computers' sound as words (hosts/audio/audio-tools.ts): only where a computer this turn may reach has an
// agent that can be heard, judged from the facts it last gave, so building the turn waits on no laptop; withheld from a
// `none` card like the records.
export const audioServerFor = (
    deps: HarnessServersDeps,
    { input, context, role, granted }: DaemonServerTurn & { readonly granted: readonly Capability[] },
): McpSdkServerConfigWithInstance | undefined => {
    if (role.powers.files === "none") {
        return undefined;
    }
    const cards = granted.filter((capability) => capability.kind === "device").map((capability) => capability.id);
    const devices = audioDevicesOf(cards, (device) => deps.hostHub.state(device).facts);
    return devices.length === 0
        ? undefined
        : createAudioServer({ sources: () => deps.audio.sources(), listening: deps.listening, devices, conversationId: input.conversationId, signal: context.base.signal });
};

// The owner's computers' cameras (hosts/camera/camera-tools.ts): only where a computer this turn may reach has an agent
// that can lend them, judged from the facts it last gave, so building the turn waits on no laptop; withheld from a
// `none` card like the records, since a snapshot lands in the workspace.
export const cameraServerFor = (
    deps: HarnessServersDeps,
    { input, role, granted }: DaemonServerTurn & { readonly granted: readonly Capability[] },
): McpSdkServerConfigWithInstance | undefined => {
    if (role.powers.files === "none") {
        return undefined;
    }
    const cards = granted.filter((capability) => capability.kind === "device").map((capability) => capability.id);
    const devices = cameraDevicesOf(cards, (device) => deps.hostHub.state(device).facts);
    return devices.length === 0
        ? undefined
        : createCameraServer({
              broker: deps.camera,
              watching: deps.watching,
              snapshots: deps.cameraSnapshots,
              workspaceRoot: deps.config.workspaceRoot,
              devices,
              conversationId: input.conversationId,
          });
};

// What paired phones are held to (phones/rules/phone-rules-tools.ts): only where the turn is granted a phone and belongs to
// a conversation, whose people decide which phones it sees and what it may change there, asked at each call.
export const phonesServerFor = (
    deps: HarnessServersDeps,
    { input, granted }: Pick<DaemonServerTurn, "input"> & { readonly granted: readonly Capability[] },
): McpSdkServerConfigWithInstance | undefined => {
    const { conversationId } = input;
    if (conversationId === undefined || !granted.some((capability) => capability.kind === "phone")) {
        return undefined;
    }
    return createPhonesServer({
        phoneRules: deps.phoneRules,
        readers: () => phoneReadersOf(deps, conversationId),
        raise: (ask, why, signal) => deps.needs.ask({ raise: { ask, why }, conversationId, signal }),
    });
};

// Flagging whoever sent what the conversation was started on (blocks/blocks-tools.ts): only where the sandbox recorded an
// input it was given, so an ordinary chat carries no tool about strangers.
export const blocksServerFor = (deps: HarnessServersDeps, { input: { conversationId } }: Pick<DaemonServerTurn, "input">): McpSdkServerConfigWithInstance | undefined =>
    conversationId === undefined || !deps.blocks.carries(conversationId) ? undefined : createBlocksServer({ blocks: deps.blocks, conversationId });

// Pictures drawn by a model of this sandbox that can (agent/run/images/): only while one can, judged from the runtimes' health
// sweep so building the turn waits on nothing (`ready`); never for a turn whose own loop draws (a native Codex turn has its
// own picture tool), nor a core-tools turn, nor a `none` card, since a picture lands in the workspace.
export const imagesOffered = ({ input, context, role }: DaemonServerTurn, ready: () => boolean): boolean =>
    role.powers.files !== "none" && !coreToolsOnly(context) && !drawsNatively(input.agent ?? "claude", input.harness ?? "native") && ready();

export const imagesServerFor = (deps: HarnessServersDeps, turn: DaemonServerTurn, ready: () => boolean = picturesReadyNow): McpSdkServerConfigWithInstance | undefined => {
    if (!imagesOffered(turn, ready)) {
        return undefined;
    }
    const { input, context } = turn;
    return createImagesServer({
        conversationId: input.conversationId,
        seed: conversationJobSeeds({ conversations: deps.conversations, agents: deps.agents, historyRoot: deps.config.historyRoot }),
        startJob: startDaemonJob,
        draw: deps.drawPicture,
        view: { agentRoot: context.effectiveCwd, tree: context.localCwd, root: deps.workspace.root },
        signal: context.base.signal,
    });
};

// The in-process servers of a harness turn, every one named in this one literal: outside-results.test.ts reads it to
// hold each to its classification, so a server mounted anywhere else would ship unchecked.
export const harnessServers = (
    deps: HarnessServersDeps,
    turn: {
        readonly input: AgentTurn;
        readonly context: TurnContext;
        readonly role: TurnRole;
        readonly browser: BrowserTurnTools;
        readonly desktop: boolean;
        readonly granted: readonly Capability[];
        readonly secrets: SecretAccess;
    },
): Record<string, McpServerConfig> => {
    const typist = secretsServerFor(deps, { ...turn, conversationId: turn.input.conversationId, signal: turn.context.base.signal });
    const watcher = watchServerFor(deps, turn);
    const dependencies = depsServerFor(deps, turn);
    const records = diagnosticsServerFor(deps, turn);
    const sound = audioServerFor(deps, turn);
    const sight = cameraServerFor(deps, turn);
    const pictures = imagesServerFor(deps, turn);
    const phoneRules = phonesServerFor(deps, turn);
    const flagging = blocksServerFor(deps, turn);
    return {
        ...(typist === undefined ? {} : { secrets: typist }),
        subagents: subagentsServerFor(deps, turn),
        ...(watcher === undefined ? {} : { watch: watcher }),
        ...opt("deps", dependencies),
        ...(records === undefined ? {} : { diagnostics: records }),
        ...(sound === undefined ? undefined : { audio: sound }),
        ...(sight === undefined ? undefined : { camera: sight }),
        ...opt("images", pictures),
        ...(phoneRules === undefined ? undefined : { phones: phoneRules }),
        ...(flagging === undefined ? undefined : { blocks: flagging }),
    };
};

// The accounts tools ride whenever this turn has browser accounts: the very set whose servers were just mounted is the
// scope those tools enforce, so a tool can never reach an account the browser was refused.
export const accountsFactoryFor = (
    deps: HarnessServersDeps,
    input: AgentTurn,
    context: TurnContext,
    granted: readonly Capability[],
): AccountsServerFactory | undefined => {
    const accounts = granted
        .filter((capability) => CAPABILITY_KIND_TRAITS[capability.kind].sandboxBrowser)
        .map((capability) => capability.id);
    if (accounts.length === 0) {
        return undefined;
    }
    return accountsServer({
        capabilities: deps.capabilities,
        root: deps.workspace.root,
        accounts,
        ...opt("conversationId", input.conversationId),
        cards: deps.cards,
        attended: input.unattended !== true,
        // The two verbs past the narrow deps (filing a new account, reading a mailbox code), injected as closures so
        // the tools stay testable without Services or a network.
        openAccount: (request) => deps.openBrowserAccount(request),
        signInUrls: (capability) => deps.accountSignInUrls(capability),
        fetchCode: fetchEmailCode,
        release: async (account, lane, detail) => {
            const verdict = await deps.credentialGate.check({
                subject: account,
                kind: "capability",
                lane,
                detail,
                conversationId: input.conversationId,
                signal: context.base.signal,
            });
            return verdict.allow ? { ok: true } : { refusal: verdict.reason };
        },
    });
};

export const harnessAccounts = (
    deps: HarnessServersDeps,
    input: AgentTurn,
    context: TurnContext,
    granted: readonly Capability[],
): Pick<TurnTools, "accountsServer"> => {
    const factory = accountsFactoryFor(deps, input, context, granted);
    return factory === undefined ? {} : { accountsServer: factory };
};
