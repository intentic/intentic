import { type ResumeNoticeReason, type SandboxNotice, sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow, WatchOutcome } from "@intentic/sandbox-contract/events/transcript";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { spokenDuration, type TurnTime, type TurnTimePart, turnTimeShares } from "@intentic/sandbox-contract/time/turn-time";
import { CONTINUE_MOVED_ON } from "@intentic/sandbox-contract/models/board/chat-situation";
import { trialSpentCode } from "@intentic/sandbox-contract/policy/failure-codes";
import { contextTrimWords } from "@intentic/sandbox-contract/schemas/context-trim";
import { accountsLabel } from "@intentic/sandbox-contract/schemas/providers/switched";
import { t } from "@intentic/ui/i18n";
import type { Audience } from "../../../app/useAudience";
import { type FailureView, failureView, legacyFailure } from "../../agent-status/failureView";
import { profileDifferences } from "../../harness/harnessProfile";
import { modelLabelFor, providerDisplayLabel } from "../../providers/providerCatalog";

/*
 * The sandbox's own notice rows in the reader's language and words. The sandbox writes each as an English sentence
 * (`text`, what older apps and stored records read) with a code and the facts it was worded from beside it
 * (`noticeCode`, sandbox-notice.ts); this says the same thing through the catalog. A row with no code, or a code this
 * build does not know (a sandbox older or newer than the app), is drawn from its text as before. The rows another
 * agent's words, a watch or an answered need open carry their facts as fields of their own, and are worded from those.
 * In English, for a developer, every line here is the sandbox's sentence word for word. The one exception is a failure in the provider's or the harness's words: its line is
 * this build's own for the failure's kind (failureView.ts), and the row opens those words as details (noticeFailure).
 */

type NoticeRow = Pick<TranscriptRow, "noticeCode" | "watchWake" | "needWake" | "agentWords" | "childNews"> & { readonly text?: string };

/** Where the row is read: a home conversation's lands are committed as well (the daemon's version-landed.ts). */
export interface NoticePlace {
    readonly home?: boolean;
}

// The land outcomes, whole sentences per audience rather than a word swapped into one: "land" and "branch" for a
// developer, "accept" and "draft" for a maker (workbench/views/vocabulary.ts).
interface LandWords {
    readonly landed: () => string;
    // A home's land, which its own commit follows, so the Changes panel the plain one points to holds none of it.
    readonly homeLanded: () => string;
    readonly landHeld: () => string;
    readonly landConflict: (files: number, repos: string) => string;
    readonly intoParent: () => string;
    readonly intoParentClash: (files: number) => string;
    readonly rebased: (commits: number) => string;
    // A catch-up between two of the agent's tool calls, which it never waited for; `base` is the commit to diff against.
    readonly rebasedBetweenTools: (commits: number, base: string | undefined) => string;
    readonly rebaseBlocked: (repos: string) => string;
}

const LAND_WORDS = {
    developer: {
        landed: () => t(`chat.sandboxNotice.developer.landed`),
        homeLanded: () => t(`chat.sandboxNotice.developer.homeLanded`),
        landHeld: () => t(`chat.sandboxNotice.developer.landHeld`),
        landConflict: (count, repos) => t(`chat.sandboxNotice.developer.landConflict`, { count, repos }, count),
        intoParent: () => t(`chat.sandboxNotice.developer.intoParent`),
        intoParentClash: (count) => t(`chat.sandboxNotice.developer.intoParentClash`, { count }, count),
        rebased: (count) => t(`chat.sandboxNotice.developer.rebased`, { count }, count),
        rebasedBetweenTools: (count, base) =>
            base === undefined
                ? t(`chat.sandboxNotice.developer.rebasedBetweenTools`, { count }, count)
                : t(`chat.sandboxNotice.developer.rebasedBetweenToolsOn`, { count, base }, count),
        rebaseBlocked: (repos) => t(`chat.sandboxNotice.developer.rebaseBlocked`, { repos }),
    },
    maker: {
        landed: () => t(`chat.sandboxNotice.maker.landed`),
        homeLanded: () => t(`chat.sandboxNotice.maker.homeLanded`),
        landHeld: () => t(`chat.sandboxNotice.maker.landHeld`),
        landConflict: (count, repos) => t(`chat.sandboxNotice.maker.landConflict`, { count, repos }, count),
        intoParent: () => t(`chat.sandboxNotice.maker.intoParent`),
        intoParentClash: (count) => t(`chat.sandboxNotice.maker.intoParentClash`, { count }, count),
        rebased: (count) => t(`chat.sandboxNotice.maker.rebased`, { count }, count),
        rebasedBetweenTools: (count) => t(`chat.sandboxNotice.maker.rebasedBetweenTools`, { count }, count),
        rebaseBlocked: (repos) => t(`chat.sandboxNotice.maker.rebaseBlocked`, { repos }),
    },
} as const satisfies Readonly<Record<Audience, LandWords>>;

const RESUMED = {
    auth: () => t(`chat.sandboxNotice.resumed.auth`),
    outage: () => t(`chat.sandboxNotice.resumed.outage`),
    offline: () => t(`chat.sandboxNotice.resumed.offline`),
    restart: () => t(`chat.sandboxNotice.resumed.restart`),
    stopped: () => t(`chat.sandboxNotice.resumed.stopped`),
    memory: () => t(`chat.sandboxNotice.resumed.memory`),
    limit: () => t(`chat.sandboxNotice.resumed.limit`),
    switched: () => t(`chat.sandboxNotice.resumed.switched`),
    carried: () => t(`chat.sandboxNotice.resumed.carried`),
    trimmed: () => t(`chat.sandboxNotice.resumed.trimmed`),
    summarized: () => t(`chat.sandboxNotice.resumed.summarized`),
    refused: () => t(`chat.sandboxNotice.resumed.refused`),
    door: () => t(`chat.sandboxNotice.resumed.door`),
    overflow: () => t(`chat.sandboxNotice.resumed.overflow`),
    inputRefused: () => t(`chat.sandboxNotice.resumed.inputRefused`),
    flagged: () => t(`chat.sandboxNotice.resumed.flagged`),
    continued: () => t(`chat.sandboxNotice.resumed.continued`),
} as const satisfies Readonly<Record<ResumeNoticeReason, () => string>>;

const WATCH_WAKE = {
    met: (note, elapsed) => t(`chat.sandboxNotice.watchWake.met`, { note, elapsed }),
    timeout: (note, elapsed) => t(`chat.sandboxNotice.watchWake.timeout`, { note, elapsed }),
    broken: (note, elapsed) => t(`chat.sandboxNotice.watchWake.broken`, { note, elapsed }),
    due: (note, elapsed) => t(`chat.sandboxNotice.watchWake.due`, { note, elapsed }),
    "restart-expired": (note, elapsed) => t(`chat.sandboxNotice.watchWake.restartExpired`, { note, elapsed }),
} as const satisfies Readonly<Record<WatchOutcome, (note: string, elapsed: string) => string>>;

// A landed turn's dependency clause, a sentence of its own after the landed one.
const dependencies = (deps: number | undefined, queued: boolean | undefined): string | undefined => {
    if (deps === undefined || deps === 0) {
        return undefined;
    }
    return queued === true ? t(`chat.sandboxNotice.depsQueued`, { count: deps }, deps) : t(`chat.sandboxNotice.depsInstalling`, { count: deps }, deps);
};

// Where an agent's own install works: the workspace root first, then the named folders, then how many more.
const installWhere = ({ root, projects, more }: Coded<`installing`>[`params`]): string | undefined => {
    const named = [...(root === true ? [t(`chat.sandboxNotice.installRoot`)] : []), ...(projects === undefined ? [] : [projects])].join(`, `);
    if (named === ``) {
        return undefined;
    }
    return more === undefined || more === 0 ? named : t(`chat.sandboxNotice.installMore`, { named, more });
};

// An agent's own install starting: into its own copy, or the main tree, in the projects it names.
const installingLine = (notice: Coded<`installing`>): string => {
    const where = installWhere(notice.params);
    if (notice.params.ownCopy) {
        return where === undefined ? t(`chat.sandboxNotice.installingOwn`) : t(`chat.sandboxNotice.installingOwnIn`, { where });
    }
    return where === undefined ? t(`chat.sandboxNotice.installingMain`) : t(`chat.sandboxNotice.installingMainIn`, { where });
};

// Sentences that each stand whole, one after another, as the sandbox's own text joins them.
const sentences = (...parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined).join(` `);

type Coded<C extends SandboxNotice[`code`]> = Extract<SandboxNotice, { code: C }>;
type LandNotice = Coded<`synced` | `intoParent` | `intoParentClash` | `landHeld` | `landConflict` | `landed`>;
type FailureNotice = Coded<
    | `retrying`
    | `retried`
    | `outageWaiting`
    | `offlineWaiting`
    | `renewing`
    | `renewalWithdrawn`
    | `reconnect`
    | `undelivered`
    | `stoppedPartway`
    | `kept`
    | `memoryHeld`
    | `failed`
>;

const LAND_CODES: ReadonlySet<SandboxNotice[`code`]> = new Set([`synced`, `intoParent`, `intoParentClash`, `landHeld`, `landConflict`, `landed`]);
const isLand = (notice: SandboxNotice): notice is LandNotice => LAND_CODES.has(notice.code);
const FAILURE_CODES: ReadonlySet<SandboxNotice[`code`]> = new Set([
    `retrying`,
    `retried`,
    `outageWaiting`,
    `offlineWaiting`,
    `renewing`,
    `renewalWithdrawn`,
    `reconnect`,
    `undelivered`,
    `stoppedPartway`,
    `kept`,
    `memoryHeld`,
    `failed`,
]);
const isFailure = (notice: SandboxNotice): notice is FailureNotice => FAILURE_CODES.has(notice.code);
// What a turn started from (the contract's notice-rows.ts): what a thin send left out, how a held turn continued, where
// a home's session started over, what the turn switched to since the one before it, and the copy of the workspace the
// sandbox had to set up again for it.
type StartingNotice = Coded<`contextTrim` | `handedOff` | `freshStart` | `switched` | `workspaceRepaired`>;
const STARTING_CODES: ReadonlySet<SandboxNotice[`code`]> = new Set([`contextTrim`, `handedOff`, `freshStart`, `switched`, `workspaceRepaired`]);
const isStarting = (notice: SandboxNotice): notice is StartingNotice => STARTING_CODES.has(notice.code);

// Where the work went, in the audience's own words.
const landLine = (notice: LandNotice, land: LandWords, place: NoticePlace): string => {
    switch (notice.code) {
        case `synced`: {
            // A row from before `cause` was said reads as a turn's opening, as it always did.
            const { commits, blocked, cause, base } = notice.params;
            const moved = commits === 0 ? undefined : cause === `between-tools` ? land.rebasedBetweenTools(commits, base) : land.rebased(commits);
            return sentences(moved, blocked === undefined ? undefined : land.rebaseBlocked(blocked));
        }
        case `intoParent`:
            return land.intoParent();
        case `intoParentClash`:
            return land.intoParentClash(notice.params.files);
        case `landHeld`:
            return land.landHeld();
        case `landConflict`:
            return land.landConflict(notice.params.files, notice.params.repos);
        case `landed`:
            // Only a home's land is named (the daemon's land-rows.ts), so a named one reads as committed wherever it is drawn.
            return sentences(
                place.home === true || notice.params?.land !== undefined ? land.homeLanded() : land.landed(),
                dependencies(notice.params?.deps, notice.params?.queued),
            );
    }
};

// A failure's own line (failureView.ts), then what the sandbox did or will do about it.
const failureLine = (notice: FailureNotice): string => {
    const message = failureView(notice.params).line;
    // A spent free trial says that one sentence and nothing more: its press (connect a model) is the whole way on.
    if (trialSpentCode(notice.params.error)) {
        return message;
    }
    switch (notice.code) {
        case `retrying`:
            return t(`chat.sandboxNotice.retrying`, { message, attempt: notice.params.attempt, of: notice.params.of });
        case `retried`:
            return t(`chat.sandboxNotice.retried`, { message, made: notice.params.made, of: notice.params.of });
        case `outageWaiting`:
            return t(`chat.sandboxNotice.outageWaiting`, { message });
        case `offlineWaiting`: {
            // Coded as its provider's outage, for what may be done about it; the line is the connection's.
            const lost = t(`chat.failure.offline`);
            return notice.params.press === true ? t(`chat.sandboxNotice.outageWaiting`, { message: lost }) : t(`chat.sandboxNotice.offlineWaiting`, { message: lost });
        }
        case `renewing`:
            return t(`chat.sandboxNotice.renewing`, { message });
        case `renewalWithdrawn`:
            return t(`chat.sandboxNotice.renewalWithdrawn`, { message });
        case `reconnect`:
            return t(`chat.sandboxNotice.reconnect`, { message });
        case `undelivered`:
            return notice.params.unattended === true ? t(`chat.sandboxNotice.undeliveredUnattended`, { message }) : t(`chat.sandboxNotice.undelivered`, { message });
        case `stoppedPartway`:
            return notice.params.switchModel === true
                ? t(`chat.sandboxNotice.stoppedPartwaySwitch`, { message })
                : t(`chat.sandboxNotice.stoppedPartway`, { message });
        case `kept`:
            return notice.params.memory === true ? t(`chat.sandboxNotice.keptMemory`, { message }) : t(`chat.sandboxNotice.kept`, { message });
        case `memoryHeld`:
            return t(`chat.sandboxNotice.memoryHeld`, { message });
        case `failed`:
            return message;
    }
};

// The notices that carry no facts: one fixed sentence each.
type PlainNotice = Coded<`compacted` | `stopped` | `questionDismissed` | `planApproved` | `keptPlanning` | `restartInterrupted`>;
const PLAIN = {
    compacted: () => t(`chat.sandboxNotice.compacted`),
    stopped: () => t(`chat.sandboxNotice.stopped`),
    questionDismissed: () => t(`chat.sandboxNotice.questionDismissed`),
    planApproved: () => t(`chat.sandboxNotice.planApproved`),
    keptPlanning: () => t(`chat.sandboxNotice.keptPlanning`),
    restartInterrupted: () => t(`chat.sandboxNotice.restartInterrupted`),
} as const satisfies Readonly<Record<PlainNotice[`code`], () => string>>;
const isPlain = (notice: SandboxNotice): notice is PlainNotice => Object.hasOwn(PLAIN, notice.code);

const codedLine = (notice: SandboxNotice, audience: Audience, place: NoticePlace): string => {
    if (isLand(notice)) {
        return landLine(notice, LAND_WORDS[audience], place);
    }
    if (isFailure(notice)) {
        return failureLine(notice);
    }
    if (isStarting(notice)) {
        return startingLine(notice, audience);
    }
    if (isPlain(notice)) {
        return PLAIN[notice.code]();
    }
    switch (notice.code) {
        case `watching`:
            return t(`chat.sandboxNotice.watching`, { note: notice.params.note, every: notice.params.every });
        case `timeSet`:
            return t(`chat.sandboxNotice.timeSet`, { note: notice.params.note, after: notice.params.after });
        case `resumed`:
            return RESUMED[notice.params.reason]();
        case `scheduledContinue`:
            return t(`chat.sandboxNotice.scheduledContinue`, { waited: notice.params.waited });
        case `keptWarm`:
            return t(`chat.sandboxNotice.keptWarm`, notice.params, notice.params.refreshes);
        case `keptCold`:
            return t(`chat.sandboxNotice.keptCold`, notice.params);
        case `installing`:
            return installingLine(notice);
        case `accountMoved`:
            return ACCOUNT_MOVED[notice.params.why](notice.params);
        case `timeSpent`:
            return timeSpentWords({ wallMs: notice.params.wallMs, parts: notice.params });
    }
};

// WHERE A LONG TURN'S TIME WENT (the contract's time/turn-time.ts), said at its end: how long it took, then each part
// that took a twentieth of it or more, largest first, as the sandbox's own sentence picks them (turnTimeSentence).
// The receipt's split (turnTimeSplit.ts) draws the same figures, and says them in this sentence to a screen reader.
const TIME_PART_WORDS = {
    model: () => t(`chat.sandboxNotice.timeSpent.parts.model`),
    provider: () => t(`chat.sandboxNotice.timeSpent.parts.provider`),
    commands: () => t(`chat.sandboxNotice.timeSpent.parts.commands`),
    memory: () => t(`chat.sandboxNotice.timeSpent.parts.memory`),
    delegated: () => t(`chat.sandboxNotice.timeSpent.parts.delegated`),
    person: () => t(`chat.sandboxNotice.timeSpent.parts.person`),
    tools: () => t(`chat.sandboxNotice.timeSpent.parts.tools`),
    sandbox: () => t(`chat.sandboxNotice.timeSpent.parts.sandbox`),
} as const satisfies Readonly<Record<TurnTimePart, () => string>>;
/** Where a turn's time went, in one line: "Took 24m: model 72%, waiting on subagents 17%, commands 8%". */
export const timeSpentWords = ({ wallMs, parts }: Pick<TurnTime, `wallMs` | `parts`>): string => {
    const elapsed = spokenDuration(wallMs);
    const shares = turnTimeShares({ wallMs, parts });
    if (shares.length === 0) {
        return t(`chat.sandboxNotice.timeSpent.took`, { elapsed });
    }
    const said = shares.map(({ part, share }) => t(`chat.sandboxNotice.timeSpent.share`, { part: TIME_PART_WORDS[part](), share: Math.round(share * 100) }));
    return t(`chat.sandboxNotice.timeSpent.tookSplit`, { elapsed, parts: said.join(`, `) });
};

const startingLine = (notice: StartingNotice, audience: Audience): string => {
    switch (notice.code) {
        case `handedOff`:
            return handedOffLine(notice.params);
        case `freshStart`:
            return audience === `maker` ? freshStartPlain(notice.params) : freshStartLine(notice.params);
        case `switched`:
            return switchedLine(notice.params);
        // The sandbox's one repair, made before the model was asked anything: what it set aside, by count.
        case `workspaceRepaired`: {
            const { layers } = notice.params;
            return layers === 0 ? t(`chat.sandboxNotice.workspaceRepaired`) : t(`chat.sandboxNotice.workspaceRepairedLayers`, { count: layers }, layers);
        }
        case `contextTrim`: {
            const { window, omitted, base } = notice.params;
            const profile = thinProfileOf(notice.params);
            if (profile !== undefined) {
                return harnessLine(notice.params, profile);
            }
            // Thinned with no window to name and no profile: no daemon writes one, so it is said in the sandbox's own words.
            if (window === undefined) {
                return contextTrimWords(notice.params);
            }
            // Clauses of one sentence, each catalog entry carrying its own joining punctuation (context-trim.ts).
            return [
                omitted === undefined ? t(`chat.sandboxNotice.contextTrim`, { window }) : t(`chat.sandboxNotice.contextTrimOmitted`, { window, omitted }),
                base ? t(`chat.sandboxNotice.contextTrimBase`) : ``,
                t(`chat.sandboxNotice.contextTrimKept`),
            ].join(``);
        }
    }
};

// A TURN ON A HARNESS PROFILE OTHER THAN THE FULL ONE (contract schemas/context-trim.ts `profile`): which it ran as, in
// the one line its row shows (harnessSubject), and the whole account behind it, opened from that row: how the profile
// differs from a full turn (read off the contract's table, models/harness/harnessProfile.ts), the notes the turn was not
// sent, a base prompt swapped where the profile's own words do not already say so, and the rules that stayed.
type ContextTrimParams = Coded<`contextTrim`>[`params`];
type ThinProfile = Exclude<HarnessProfile, `strong`>;
const thinProfileOf = ({ profile }: ContextTrimParams): ThinProfile | undefined => (profile === undefined || profile === `strong` ? undefined : profile);
const RAN_AS = {
    lean: (window) => (window === undefined ? t(`chat.sandboxNotice.harness.lean`) : t(`chat.sandboxNotice.harness.leanWindow`, { window })),
    standard: (window) => (window === undefined ? t(`chat.sandboxNotice.harness.standard`) : t(`chat.sandboxNotice.harness.standardWindow`, { window })),
} as const satisfies Readonly<Record<ThinProfile, (window: string | undefined) => string>>;
const harnessLine = (params: ContextTrimParams, profile: ThinProfile): string => {
    return sentences(
        `${RAN_AS[profile](params.window)}.`,
        ...profileDifferences(profile),
        params.omitted === undefined ? undefined : t(`chat.sandboxNotice.harness.notSent`, { omitted: params.omitted }),
        params.base && HARNESS_PROFILE_SETTINGS[profile].basePrompt !== `lean` ? t(`chat.sandboxNotice.harness.base`) : undefined,
        t(`chat.sandboxNotice.harness.kept`),
    );
};

/** The harness profile a turn ran on, read off its notice row, where it was one other than the full one. */
export const ranProfileOf = (row: NoticeRow): ThinProfile | undefined => {
    const notice = sandboxNoticeOf(row);
    return notice?.code === `contextTrim` ? thinProfileOf(notice.params) : undefined;
};

/** Which harness profile a turn ran as, in its row's one line, for a turn that ran on one other than the full one; its whole account is the row's line (noticeLine), behind the row's press. */
export const harnessSubject = (row: NoticeRow): string | undefined => {
    const notice = sandboxNoticeOf(row);
    if (notice?.code !== `contextTrim`) {
        return undefined;
    }
    const profile = thinProfileOf(notice.params);
    return profile === undefined ? undefined : RAN_AS[profile](notice.params.window);
};

// Where a turn ran instead of the conversation's account, and why, both accounts by name (notice-rows.ts accountMovedRow).
type AccountMoved = Coded<`accountMoved`>[`params`];
const ACCOUNT_MOVED = {
    refused: ({ from, to }) => t(`chat.sandboxNotice.accountMoved.refused`, { from, to }),
    spent: ({ from, to }) => t(`chat.sandboxNotice.accountMoved.spent`, { from, to }),
    reach: ({ from, to }) => t(`chat.sandboxNotice.accountMoved.reach`, { from, to }),
    avoided: ({ from, to }) => t(`chat.sandboxNotice.accountMoved.avoided`, { from, to }),
    cold: ({ from, to }) => t(`chat.sandboxNotice.accountMoved.cold`, { from, to }),
} as const satisfies Readonly<Record<AccountMoved[`why`], (move: AccountMoved) => string>>;

// How a held turn continued after a spent allowance: the whole session, a trimmed copy, or a summary (handoff.ts).
const handedOffLine = (params: Extract<SandboxNotice, { code: "handedOff" }>["params"]): string => {
    const { mode, tokens, from, model } = params;
    if (params.fellBack === true) {
        const line = mode === `trim` ? t(`chat.sandboxNotice.handedOff.trimFellBack`) : t(`chat.sandboxNotice.handedOff.summaryFellBack`);
        return params.reason === undefined ? line : `${line} ${t(`chat.sandboxNotice.handedOff.reason`, { reason: params.reason })}`;
    }
    if (mode === `carry`) {
        return tokens === undefined ? t(`chat.sandboxNotice.handedOff.carry`) : t(`chat.sandboxNotice.handedOff.carrySized`, { tokens });
    }
    if (mode === `summary`) {
        return model === undefined ? t(`chat.sandboxNotice.handedOff.summary`) : t(`chat.sandboxNotice.handedOff.summaryBy`, { model });
    }
    const cleared = params.cleared ?? 0;
    if (tokens === undefined) {
        return t(`chat.sandboxNotice.handedOff.trim`, { cleared }, cleared);
    }
    return from === undefined
        ? t(`chat.sandboxNotice.handedOff.trimSized`, { tokens, cleared }, cleared)
        : t(`chat.sandboxNotice.handedOff.trimFrom`, { tokens, from, cleared }, cleared);
};

// Where a long-lived conversation's memory starts over (handoff.ts freshStartLine): why, then what the fresh session
// opened with, two clauses the sandbox's own sentence joins with a comma; a new topic and deleted messages, which leave
// neither a summary nor messages to open on, say it in one.
type FreshStart = Extract<SandboxNotice, { code: "freshStart" }>["params"];
type StartedOver = Exclude<FreshStart["why"], "topic" | "cleared">;
const fromNothing = ({ why, summarized }: FreshStart): string => {
    if (why === `cleared`) {
        return t(`chat.sandboxNotice.freshStart.cleared`);
    }
    return summarized ? t(`chat.sandboxNotice.freshStart.topicKept`) : t(`chat.sandboxNotice.freshStart.topic`);
};
const FRESH_WHY = {
    budget: (from) => (from === undefined ? t(`chat.sandboxNotice.freshStart.budget`) : t(`chat.sandboxNotice.freshStart.budgetFrom`, { from })),
    cold: (from) => (from === undefined ? t(`chat.sandboxNotice.freshStart.cold`) : t(`chat.sandboxNotice.freshStart.coldFrom`, { from })),
    asked: () => t(`chat.sandboxNotice.freshStart.asked`),
} as const satisfies Readonly<Record<StartedOver, (from: string | undefined) => string>>;
const freshStartLine = (fresh: FreshStart): string => {
    const { why, from, model, summarized } = fresh;
    if (why === `topic` || why === `cleared`) {
        return fromNothing(fresh);
    }
    if (!summarized) {
        return `${FRESH_WHY[why](from)}${t(`chat.sandboxNotice.freshStart.recent`)}`;
    }
    const carried = model === undefined ? t(`chat.sandboxNotice.freshStart.summary`) : t(`chat.sandboxNotice.freshStart.summaryBy`, { model });
    return `${FRESH_WHY[why](from)}${carried}`;
};
// A maker's: the same two clauses without a token count or the model's name, which say nothing to them.
const FRESH_WHY_PLAIN = {
    budget: () => t(`chat.sandboxNotice.freshStart.plain.budget`),
    cold: () => t(`chat.sandboxNotice.freshStart.plain.cold`),
    asked: () => t(`chat.sandboxNotice.freshStart.asked`),
} as const satisfies Readonly<Record<StartedOver, () => string>>;
const freshStartPlain = (fresh: FreshStart): string => {
    const { why, summarized } = fresh;
    return why === `topic` || why === `cleared`
        ? fromNothing(fresh)
        : `${FRESH_WHY_PLAIN[why]()}${summarized ? t(`chat.sandboxNotice.freshStart.plain.summary`) : t(`chat.sandboxNotice.freshStart.plain.recent`)}`;
};

// What a turn switched to since the one before it (switched.ts switchedLine): the part that changed, named as the app
// names providers and models, then whether the session went with it.
type Switched = Extract<SandboxNotice, { code: "switched" }>["params"];
const switchedTo = ({ segment, provider, model, account, loop }: Switched): string => {
    switch (segment) {
        case `provider`:
            return t(`chat.sandboxNotice.switched.provider`, { provider: providerDisplayLabel(provider) });
        case `account`:
            return account === undefined
                ? t(`chat.sandboxNotice.switched.anotherAccount`, { provider: accountsLabel(provider) })
                : t(`chat.sandboxNotice.switched.account`, { account });
        case `loop`:
            return loop === undefined ? t(`chat.sandboxNotice.switched.anotherLoop`) : t(`chat.sandboxNotice.switched.loop`, { loop });
        case `model`:
            return model === undefined
                ? t(`chat.sandboxNotice.switched.anotherModel`)
                : t(`chat.sandboxNotice.switched.model`, { model: modelLabelFor(provider, model) });
    }
};
const switchedLine = (params: Switched): string =>
    `${switchedTo(params)}${params.fresh ? t(`chat.sandboxNotice.switched.fresh`) : t(`chat.sandboxNotice.switched.same`)}`;

// Another agent's words, named by its title where it had one, else by its id.
const agentWordsLine = ({ kind, from, title, failed, stopped, machine, sandbox }: NonNullable<TranscriptRow["agentWords"]>): string => {
    if (sandbox !== undefined) {
        const name = title ?? from;
        return sandbox.sent === `task` ? t(`chat.sandboxNotice.agentWords.sandboxTask`, { name }) : t(`chat.sandboxNotice.agentWords.sandboxMessage`, { name });
    }
    if (kind === `peer`) {
        return title === undefined ? t(`chat.sandboxNotice.agentWords.peer`, { from }) : t(`chat.sandboxNotice.agentWords.peerTitled`, { from, title });
    }
    // A child is named by its title alone (its id is noise beside one), and by the machine it ran on when that was not here.
    const on = machine !== undefined;
    if (failed === true) {
        if (title === undefined) {
            return on ? t(`chat.sandboxNotice.agentWords.childFailedOn`, { from, machine }) : t(`chat.sandboxNotice.agentWords.childFailed`, { from });
        }
        return on
            ? t(`chat.sandboxNotice.agentWords.childFailedTitledOn`, { title, machine })
            : t(`chat.sandboxNotice.agentWords.childFailedTitled`, { title });
    }
    if (stopped === true) {
        if (title === undefined) {
            return on ? t(`chat.sandboxNotice.agentWords.childStoppedOn`, { from, machine }) : t(`chat.sandboxNotice.agentWords.childStopped`, { from });
        }
        return on
            ? t(`chat.sandboxNotice.agentWords.childStoppedTitledOn`, { title, machine })
            : t(`chat.sandboxNotice.agentWords.childStoppedTitled`, { title });
    }
    if (title === undefined) {
        return on ? t(`chat.sandboxNotice.agentWords.childFinishedOn`, { from, machine }) : t(`chat.sandboxNotice.agentWords.childFinished`, { from });
    }
    return on
        ? t(`chat.sandboxNotice.agentWords.childFinishedTitledOn`, { title, machine })
        : t(`chat.sandboxNotice.agentWords.childFinishedTitled`, { title });
};

/** The notice's line in the reader's language and words; undefined when only its own text can say it. */
export const noticeLine = (row: NoticeRow, audience: Audience, place: NoticePlace = {}): string | undefined => {
    const notice = sandboxNoticeOf(row);
    if (notice !== undefined) {
        return codedLine(notice, audience, place);
    }
    if (row.watchWake !== undefined) {
        return WATCH_WAKE[row.watchWake.outcome](row.watchWake.note, row.watchWake.elapsed);
    }
    if (row.needWake !== undefined) {
        return row.needWake.outcome === `met`
            ? t(`chat.sandboxNotice.needWake.met`, { title: row.needWake.title })
            : t(`chat.sandboxNotice.needWake.declined`, { title: row.needWake.title });
    }
    if (row.agentWords !== undefined) {
        return agentWordsLine(row.agentWords);
    }
    // A row written before failures were coded, recognised as a provider's failure by its marks: what it says (legacyFailure).
    return row.text === undefined ? undefined : legacyFailure(row.text)?.line;
};

/** The failure a row reports (its line, and the words its details hold); undefined for every other notice. */
export const noticeFailure = (row: NoticeRow): FailureView | undefined => {
    const notice = sandboxNoticeOf(row);
    if (notice !== undefined) {
        return isFailure(notice) ? failureView(notice.params) : undefined;
    }
    const unworded = row.watchWake === undefined && row.needWake === undefined && row.agentWords === undefined && row.childNews === undefined;
    return unworded && row.text !== undefined ? legacyFailure(row.text) : undefined;
};

// What a daemon says when a conversation's turn is already running, word for word: the resume refusal, an older build's
// refusal of a message (from before a busy conversation queued it instead), the begin refusal
// (`_sandbox/sandbox/src/agent/run/placement/turn-placement.ts`), and a Continue offered on an ending gone since. A refusal is a status and a sentence, no code, and
// the older builds that say the second will never send one.
const KNOWN_REFUSALS: ReadonlyMap<string, () => string> = new Map([
    [`a turn is already running in that conversation`, () => t(`chat.sandboxNotice.turnRunning`)],
    [`a turn is already running for this conversation`, () => t(`chat.sandboxNotice.turnRunning`)],
    [CONTINUE_MOVED_ON, () => t(`chat.sandboxNotice.continueMovedOn`)],
    [`This agent is already running a turn, wait for it to finish.`, () => t(`chat.sandboxNotice.agentBusy`)],
]);

/** A refusal the daemon worded, in the reader's language where it is one this build knows; any other as it was said. */
export const refusalWords = (said: string): string => KNOWN_REFUSALS.get(said.trim())?.() ?? said;
