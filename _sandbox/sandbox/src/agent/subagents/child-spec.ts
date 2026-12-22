import { canonicalProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentHarness, AgentProvider, TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { ChildRun } from "@intentic/sandbox-contract/events/requests";
import type { LimitPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { canonicalHarness, loopLabel, loopOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { failureTraitsOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { Services } from "../../composition.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import { opt } from "../../opt.js";
import { RUNNER_PREP_FAILED } from "../../runners/runner-dispatch.js";
import { turnStandingOf } from "../../conversations/actor/turn-standing.js";
import type { ChildParent, ChildRecord, ChildSpawnSpec, DrivenTurn, PendingChildCard } from "./children.js";

/** Another provider and model for a child's next turn, in the same worktree (sendToChild, a spawn's fallbacks). */
export interface ChildRehome {
    readonly provider: AgentProvider;
    readonly model: string;
    readonly harness?: AgentHarness;
    readonly effort?: string;
}

// What a spawned child runs as, read off its spec alone: its routing and profile, a move's spec, and which of its
// endings move it on or count against its provider. children.ts holds the records these are asked of.

// Whether the served model is the one asked for, as a parent means it: the asked name may be an alias the served id
// spells out ("opus" served as "claude-opus-5-5") or carry no window suffix ("[1m]"), but a served id shorter than the
// asked one is another model ("kimi-k3" for "kimi-k3-256k").
export const sameModel = (served: string, asked: string): boolean => {
    const plain = (id: string): string => id.toLowerCase().replace(/\[.*\]$/u, "");
    return plain(served).includes(plain(asked));
};

// Refusals no wait soon answers: the account itself refused, an account the people the child works for may not spend, a
// routed provider whose accounts left wait on their owner's verification, a model off the plan, a spent allowance with
// no re-run booked (none named, or one past the child's horizon, children.ts childRerunHorizonMs), and the free trial,
// retired on 2026-12-21.
const REFUSED_OUTRIGHT: ReadonlySet<string> = new Set([
    "account-not-entitled",
    "account-not-allowed",
    "account-not-verified",
    "claude-not-entitled",
    "model-unavailable",
    "key-refused",
    "trial-unavailable",
]);

// Whether this failure moves the child onto its spawn's next fallback rather than ending it.
export const movesOn = (spec: Pick<ChildSpawnSpec, "fallbacks">, event: Extract<AgentEvent, { kind: "error" }>): boolean =>
    (spec.fallbacks?.length ?? 0) > 0 &&
    event.code !== undefined &&
    (REFUSED_OUTRIGHT.has(event.code) || (event.code === "rate_limit" && event.autoResume !== "scheduled"));

// Failures that are this sandbox's, not the provider's: they say nothing about the provider's lane.
const SANDBOX_SIDE: ReadonlySet<string> = new Set([
    "sandbox-memory-low",
    "workspace-setup",
    "workspace-broken",
    "sandbox-disk-low",
    "privacy-unshielded",
    "privacy-instructions",
    "tools-unenforced",
    "agent-domain-refused",
]);

// What a child's failure tells its siblings about its provider: a refusal its provider's own frame said, never a start
// this sandbox could not make (memory, its own view of the workspace, a runner's copy of it: the shinobi-society audit's
// spawns were told "Siblings on this provider were refused" of a runner that could not prepare, 2026-11-17).
export const providerRefusal = (turn: DrivenTurn): string | undefined =>
    turn.errored && (turn.code === undefined || !SANDBOX_SIDE.has(turn.code)) && turn.failure?.startsWith(RUNNER_PREP_FAILED) !== true ? turn.failure : undefined;

// Whether a child's failure was its provider's capacity (a spent allowance, a rate limit, the provider failing past its
// retries): the only failures an account coming back answers (capacity-reopened.ts). A runner's workspace prep failing,
// or anything else nothing coded, is not one (2026-11-17, the shinobi-society audit).
export const failedOnCapacity = (turn: DrivenTurn): boolean => {
    const traits = failureTraitsOf(turn.errored ? turn.code : undefined);
    return traits !== undefined && (traits.course === "limit" || traits.course === "outage" || traits.kind === "limit");
};

// A function that runs once, however often it is called: a seat freed by a move must not be freed again by the settle.
export const onceOnly = (run: () => void): (() => void) => {
    let ran = false;
    return () => {
        if (!ran) {
            ran = true;
            run();
        }
    };
};

/* A CHILD THAT NAMES NO PROVIDER OR MODEL RUNS ON ITS PARENT'S OWN (2026-12-01, ADEMark C1). Both were required, and the
   spawn's words said only "name your own": a lead guessed `anthropic` for this sandbox's `claude`, all four of its
   children were refused, and it loaded `providers`, read it and spawned each again, about 0.8 min lost. A spawn now
   takes what it leaves out from the turn that spawns, as Claude Code's own subagents inherit their parent's model, and
   the spawn's words name that turn's own ids (subagent-wait.ts). A named provider or model still wins.
   ITS EFFORT TOO (2026-12-08, ADEMark C1). A spawn naming no effort ran at extra-high whatever its parent ran at
   (spawn-catalog.ts withChildEffort), so a lead asked for high effort, as ADEMark pins it, fanned out to four children at
   extra-high: those runs wrote 101K to 117K output tokens against Claude Code's 75K to 88K, whose subagents think as
   hard as their parent, and the slowest child set the build's time. A child on its parent's own model now thinks as
   hard as that turn; extra-high is left for a turn that named no level. Measured the same day, interleaved, three runs
   each: 3.8 min and $2.01 at the median against Claude Code's 5.5 min and $3.27, every group passed. */

/** The provider, model and effort the spawning turn runs on: what a spawn naming none of them runs on too. */
export interface OwnLane {
    readonly provider: AgentProvider;
    // Undefined where the turn named none: a spawn on its provider must then name one.
    readonly model?: string | undefined;
    // How hard the turn thinks, where it named a level: a child on the same model thinks as hard (onOwnLane).
    readonly effort?: string | undefined;
}

/** A spawn as a door takes it: `provider` and `model` may be left out, for the spawning turn's own. */
export type ChildSpawnAsk = Omit<ChildSpawnSpec, "provider" | "model"> & {
    readonly provider?: AgentProvider | undefined;
    readonly model?: string | undefined;
};

/** The spawning turn's own lane, as its routed turn names it; undefined for a turn routed nowhere yet. */
export const ownLaneOf = (turn: {
    readonly agent?: AgentProvider | undefined;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
}): OwnLane | undefined =>
    turn.agent === undefined
        ? undefined
        : {
              provider: canonicalProvider(turn.agent),
              ...opt("model", turn.model === "" ? undefined : turn.model),
              ...opt("effort", turn.effort === "" ? undefined : turn.effort),
          };

/** The lane a parent's spawns default to: its live turn's, with the model its record keeps where that turn named none
 *  (the registry keeps a provider's last model, agents-registry.ts settingsOf), or the record's alone with no live turn
 *  handed over (a runner's forwarded call). One reading for the spawn's words and the spawn itself. */
export const parentLaneOf = (
    agents: { readonly entry: (id: string) => { readonly profile: { readonly provider: AgentProvider; readonly model?: string | undefined } } | undefined },
    conversationId: string,
    live: OwnLane | undefined,
): OwnLane | undefined => {
    const profile = agents.entry(conversationId)?.profile;
    const recorded = profile === undefined ? undefined : ownLaneOf({ agent: profile.provider, model: profile.model });
    const turn = live === undefined ? undefined : ownLaneOf({ agent: live.provider, model: live.model, effort: live.effort });
    if (turn === undefined) {
        return recorded;
    }
    return turn.model === undefined && recorded?.provider === turn.provider ? { ...recorded, ...opt("effort", turn.effort) } : turn;
};

// Why a spawn could not be placed on a lane: what it left out is not known, so the parent names it.
const laneMissingWords = (provider: AgentProvider | undefined): string =>
    provider === undefined
        ? "Name a provider and a model: this turn's own are not known here. `providers` lists what is connected."
        : `Name a model of ${provider} too: this turn's own is not one of ${provider}'s, or is not known here. \`providers\` lists ${provider}'s models.`;

/** A spawn with what it left out taken from the spawning turn's lane: its provider, its model on that provider alone,
 *  and its effort on that model alone. */
export const onOwnLane = (ask: ChildSpawnAsk, own: OwnLane | undefined): ChildSpawnSpec | { readonly refused: string } => {
    const provider = ask.provider === undefined ? own?.provider : canonicalProvider(ask.provider);
    // A model is a provider's own word: the turn's model goes with a child only onto the turn's provider.
    const model = ask.model ?? (provider !== undefined && provider === own?.provider ? own.model : undefined);
    if (provider === undefined || model === undefined) {
        return { refused: laneMissingWords(provider) };
    }
    // An effort is a model's own word too: the turn's goes with a child only onto the turn's own model.
    const effort = ask.effort ?? (provider === own?.provider && model === own.model ? own.effort : undefined);
    return { ...ask, provider, model, ...opt("effort", effort) };
};

// `provider` and `model` are filled from the spawning turn where a spawn leaves them out (onOwnLane), and required past
// it. `harness` still defaults to "native" (the provider's own loop), which spends no extra allowance and needs no
// account; a loop the provider doesn't offer reads as that too, so the child is placed and floored for the loop that
// will actually run it.
/** Where a child's turns run: its provider, the loop that runs it, and its model. */
export interface ChildRoute {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    readonly model: string;
}

export const childRouting = (spec: ChildSpawnSpec): ChildRoute => ({
    provider: spec.provider,
    harness: canonicalHarness(spec.provider, spec.harness),
    model: spec.model,
});

// A spawn or a move as the supervisor takes it in (childSupervisor), with every provider it names read as the provider
// it is: an agent repeats a runtime's own alias for its provider (canonicalProvider), and whichever door it came through
// (the subagent tools, Cursor's, the HTTP routes), nothing past the supervisor sees anything but canonical ids.
export const canonicalRehome = <T extends ChildRehome>(to: T): T => ({ ...to, provider: canonicalProvider(to.provider) });
export const canonicalSpawn = (spec: ChildSpawnSpec): ChildSpawnSpec => ({
    ...spec,
    provider: canonicalProvider(spec.provider),
    ...opt("fallbacks", spec.fallbacks?.map(canonicalRehome)),
});

// A child wears its parent's role: the card or built-in the parent's own turn wore, as its standing recorded it
// (turn-plan.ts). Before, every child was unwatched with no role, so No accounts: a child of a chat acting as Full
// access or as a card lost the accounts its parent was handed. Whatever the ask named is dropped, never trusted. Its
// answer to a safety stop is its parent's too (2026-12-01), so a run that may fall back does so all the way down.
export const wearingParent = (actors: Parameters<typeof turnStandingOf>[0], parent: ChildParent, ask: ChildSpawnSpec): ChildSpawnSpec => {
    const { actsAs: _asked, safeguardFallback: _alsoAsked, ...rest } = ask;
    const standing = turnStandingOf(actors, parent.conversationId);
    return { ...rest, ...opt("actsAs", standing?.role?.id), ...opt("safeguardFallback", standing?.safeguardFallback) };
};

// Every child turn's profile: its own worktree, so parallel children and the parent never edit the same files, nobody at
// a composer, and its parent's role (wearingParent). With none recorded it names none, and being unwatched wears No
// accounts. No `runRole`: the parent's own provider and model pick decides, not a settings-row default.
export const childProfile = (spec: ChildSpawnSpec): TurnProfile => {
    const { provider, harness, model } = childRouting(spec);
    const profile: TurnProfile = {
        agent: provider,
        harness,
        model,
        isolated: true,
        unattended: true,
        ...opt("actsAs", spec.actsAs),
        ...opt("safeguardFallback", spec.safeguardFallback),
    };
    // Each knob only where one was named: an absent one is the model's own default.
    if (spec.effort !== undefined) {
        profile.effort = spec.effort;
    }
    if (spec.thinking !== undefined) {
        profile.thinking = spec.thinking;
    }
    if (spec.fast !== undefined) {
        profile.fast = spec.fast;
    }
    if (spec.account !== undefined) {
        profile.account = spec.account;
    }
    return profile;
};

// A spec while it is being put together, before it is handed on as the readonly one.
type SpecDraft = { -readonly [K in keyof ChildSpawnSpec]: ChildSpawnSpec[K] };

// The spec the owner allowed, when they re-pointed the child on the card: their run replaces the agent's whole, so an
// effort or an account the agent named for its own model never rides along onto another.
export const withRun = (spec: ChildSpawnSpec, run: ChildRun): ChildSpawnSpec => {
    const { harness: _harness, account: _account, effort: _effort, thinking: _thinking, fast: _fast, ...task } = spec;
    const next: SpecDraft = { ...task, provider: run.provider, model: run.model };
    if (run.harness !== undefined) {
        next.harness = run.harness;
    }
    if (run.account !== undefined) {
        next.account = run.account;
    }
    if (run.effort !== undefined) {
        next.effort = run.effort;
    }
    if (run.thinking !== undefined) {
        next.thinking = run.thinking;
    }
    if (run.fast !== undefined) {
        next.fast = run.fast;
    }
    return next;
};

// A run in words for the parent's tool result: provider and model as the ids the agent spawns with, since that is its
// vocabulary, and each knob only when one was named.
const runWords = (run: ChildRun): string =>
    [
        `${run.provider}/${run.model}`,
        run.effort !== undefined ? `${run.effort} effort` : undefined,
        run.thinking === false ? "no extended thinking" : undefined,
        run.fast === true ? "fast speed" : undefined,
        run.harness !== undefined && canonicalHarness(run.provider, run.harness) !== "native"
            ? `the ${loopLabel(run.provider, loopOf(run.provider, run.harness))} loop`
            : undefined,
        run.account !== undefined ? `account ${run.account}` : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(", ");

/** What the parent is told when the owner started its child on something else, so its own report names the right model. */
export const repointedNote = (asked: ChildRun, run: ChildRun): string =>
    `The owner changed what it runs on before allowing it: it runs on ${runWords(run)}, not on ${runWords(asked)} as you asked.`;

// A child's task in one line, as its roster row and the gate's card both show it.
export const taskLine = (spec: Pick<ChildSpawnSpec, "prompt" | "description">): string =>
    (spec.description ?? spec.prompt).replaceAll(/\s+/gu, " ").trim().slice(0, 200);

// What the turn that opens a child's conversation says of it beyond its task, which the registry reads off that turn
// alone. Its title is the parent's own words when the parent described it, a name the naming pass keeps, else the
// prompt's head for that pass to name. And nobody watches a child while its parent waits on it, so a child answers a
// spent allowance itself, whatever the sandbox's standing answer: `move`, onto another account of its provider with room
// right away (the fan-out planner's pick, agent/models/sibling-account.ts), else its turn goes again once the allowance
// reopens. Before 2026-10-20 a child only waited for the reset: ten stopped together while the account beside theirs read
// 84% left, and their fallbacks moved four of them onto another provider first. A turn
// that stopped short (a vendor loop's hard cap reached mid-work, a crashed harness) is carried on the same way, on the
// stop ladder's bounded tries: two Gemini children that had edited a dozen files each ended as plain failures at the
// 30-minute cap, and their work was rescued by hand (2026-10-17).
export const childOpening = (spec: ChildSpawnSpec, sandboxLimit: LimitPolicy): Pick<TurnInput, "title" | "titleSource" | "postures" | "freshOf" | "checkoutPaths"> => ({
    title: taskLine(spec).slice(0, 80),
    ...opt("titleSource", spec.description === undefined ? undefined : ("model" as const)),
    postures: { ...opt("limit", sandboxLimit === "move" ? undefined : ("move" as const)), stopped: "retry" },
    // A review or test of a subagent's work opens on that work (agent/context/fresh-session.ts), reporting to this parent.
    ...opt("freshOf", spec.freshOf),
    ...opt("checkoutPaths", spec.paths),
});

// A child's spec on another provider and model: its task, description and placement kept, every knob of the old model
// dropped, since an effort or an account named for one model means nothing on another.
export const rehomedSpec = (spec: ChildSpawnSpec, to: ChildRehome, fallbacks?: readonly ChildRehome[]): ChildSpawnSpec => {
    const { harness: _harness, account: _account, effort: _effort, thinking: _thinking, fast: _fast, fallbacks: _fallbacks, ...task } = spec;
    const next: SpecDraft = { ...task, provider: to.provider, model: to.model };
    if (to.harness !== undefined) {
        next.harness = to.harness;
    }
    if (to.effort !== undefined) {
        next.effort = to.effort;
    }
    if (fallbacks !== undefined && fallbacks.length > 0) {
        next.fallbacks = fallbacks;
    }
    return next;
};

/** Points a settled or paused child at another provider for its next turn. Its session stays with the provider that
 *  minted it, so the next turn opens a fresh one seeded from the child's own record (child-start.ts) on top of the same
 *  worktree. Answers how to put it back, for a move whose turn could not be started. */
export const rehomeChild = (kid: ChildRecord, spec: ChildSpawnSpec): (() => void) => {
    const { spec: from, opened } = kid;
    const { provider, harness, model } = childRouting(spec);
    kid.spec = { ...spec, provider, harness, model };
    kid.opened = false;
    return () => {
        kid.spec = from;
        kid.opened = opened;
    };
};

/**
 * A child's spec on what it runs on now. Once a runtime has opened a session where its parent named, that is its
 * conversation's own record, so a follow-up goes on where a person or a re-run left it; until then, what the parent named.
 * Never the account the conversation remembers: a named account is one turn's own pick, which nothing then moves
 * (agents-store.ts conversationProfile), so the planner is left to fill it in.
 */
export const runsAs = (agents: Pick<Services["agents"], "entry">, childId: string, kid: Pick<ChildRecord, "spec" | "opened">): ChildSpawnSpec => {
    const profile = kid.opened ? agents.entry(childId)?.profile : undefined;
    if (profile === undefined) {
        return kid.spec;
    }
    const { harness: _harness, effort: _effort, thinking: _thinking, fast: _fast, account: _account, ...task } = kid.spec;
    return {
        ...task,
        provider: profile.provider,
        model: profile.model ?? kid.spec.model,
        harness: profile.harness,
        ...opt("effort", profile.effort),
        ...opt("thinking", profile.thinking),
        ...opt("fast", profile.fast),
    };
};

// What the child is parked on. `wait` gets only the summary; pendingQuestionOf exposes the full card so a parent can
// answer, not just report.
export const pendingOf = (event: AgentEvent): { readonly card: PendingChildCard; readonly summary: string } | undefined => {
    if (event.kind === "question") {
        return {
            card: { kind: "question", requestId: event.requestId, questions: event.questions },
            summary: event.questions[0]?.question ?? "Waiting on a question.",
        };
    }
    if (event.kind === "permission") {
        return {
            card: { kind: "permission", requestId: event.requestId },
            summary: event.title ?? `Waiting on permission for ${event.toolName}.`,
        };
    }
    if (event.kind === "plan") {
        return { card: { kind: "plan", requestId: event.requestId }, summary: "Waiting for its plan to be approved." };
    }
    return undefined;
};

// A child's record, as it is filed before its first turn: resolved routing rather than the raw spec.
export const childRecordOf = (spec: ChildSpawnSpec, depth: number): ChildRecord => {
    const { provider, harness, model } = childRouting(spec);
    return {
        spec: { ...spec, provider, harness, model },
        opened: false,
        depth,
        turn: undefined,
        startedAt: Date.now(),
        messageHeld: false,
        turns: 0,
        oomKillsAtStart: undefined,
        report: undefined,
        result: undefined,
        submitted: undefined,
    };
};

/** A turn of a child's as it is filed, before anything of it has happened; `carriesBrief`, that it opens with the child's brief. */
export const drivenTurn = (carriesBrief: boolean): DrivenTurn => ({
    waits: undefined,
    pending: undefined,
    cancelled: false,
    movingOn: undefined,
    bubble: "",
    report: "",
    toolUses: 0,
    tokens: 0,
    failure: undefined,
    rerun: undefined,
    answered: false,
    code: undefined,
    substituted: false,
    errored: false,
    carriesBrief,
    ceiling: false,
});
