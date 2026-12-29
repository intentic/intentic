import { errorMessage } from "@intentic/base/errors";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { leftOpenAsks, type SessionOwner, type TurnReach } from "@intentic/sandbox-contract/schemas/agents";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { readableProviderText } from "../../engines/provider-error-text.js";
import type { Services } from "../../composition.js";
import { agentRepoChanges } from "../land/agent-changes.js";
import { diffStatOf } from "../land/change-modules.js";
import { quoted, type QuotedLine } from "../../sessions/search/search-index.js";
import { transcriptFile } from "../../sessions/transcript-record.js";
import { type FleetNow, fleetNow } from "./fleet-now.js";
import { type FleetTurn, fleetTurns } from "./fleet-turns.js";
import { ROSTER } from "../actor/subagent-roster.js";
import { stoppedUnlanded } from "./fleet-left-off.js";
import { type FleetDriftRow, type FleetOverlap, type FleetRefusedBy, fleetDriftRow, fleetOverlapOf, fleetRefusedBy, TOUCHING_SHOWN } from "./fleet-overlap.js";
import { type Ending, endingStatus, isIsolated, type PersistedAgent, reposOf } from "../registry/agents-store.js";
import { matchOf, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { oneLine } from "@intentic/base/one-line";
import { present } from "../../opt.js";

// The join behind `agents ls|show|find`: everything about one conversation in a single answer, from a handle alone.
// Read-only; steering is `agents send`, landing, archiving and discarding are the board's own actions. Returns data,
// not text; the CLI renders it.

export type FleetRecallDeps = Pick<Services, "agents" | "conversations" | "agentWorktrees" | "transcripts" | "saidIndex"> & Partial<Pick<Services, "inFlight">>;

// These spellings resolve to a handle, in this order, first hit wins, exact before fuzzy so an id is never shadowed by a
// prefix:
// - id
// - branch (`agent/<id>`)
// - session id
// - unambiguous session id prefix (eight hex digits or more), or a terminal named for one (`agent-<8 hex>-%N.log`)
// - unambiguous id prefix
// - unambiguous title substring
// fleet-handles.ts adds what only a record the registry does not hold can answer: retired sessions, runs, turns and
// in-process subagents.
export type HandleResolution =
    // `via` says how a handle that is none of the conversation's own names led to it.
    | { readonly kind: "found"; readonly entry: PersistedAgent; readonly via?: string }
    // Several matches: named rather than picked silently, so a caller does not read about the wrong agent.
    | { readonly kind: "ambiguous"; readonly candidates: readonly PersistedAgent[] }
    | { readonly kind: "unknown" };

// Cap on ambiguous candidates shown; more than this is a signal to search, not a list to print.
const AMBIGUITY_LIMIT = 6;

const foldOf = (text: string): string => text.toLowerCase();

const allEntries = (deps: FleetRecallDeps): PersistedAgent[] =>
    deps.agents.ids().flatMap((id) => {
        const entry = deps.agents.entry(id);
        return entry === undefined ? [] : [entry];
    });

// The three exact spellings (id, `agent/<id>` branch, session id), tried before either fuzzy pass. Session id also
// checks the live registry, since a running conversation's first turn has not flushed its session to the column yet.
const exactly = (deps: FleetRecallDeps, entries: readonly PersistedAgent[], wanted: string): PersistedAgent | undefined =>
    deps.agents.entry(wanted) ??
    (wanted.startsWith("agent/") ? deps.agents.entry(wanted.slice("agent/".length)) : undefined) ??
    entries.find((entry) => entry.placement.kind === "worktree" && entry.placement.branch === wanted) ??
    entries.find((entry) => entry.sessionId === wanted || deps.conversations.sessionIdOf(entry.id) === wanted);

// Whether its name holds the folded needle.
const titled = (entry: PersistedAgent, needle: string): boolean => entry.social.title !== undefined && foldOf(entry.social.title.text).includes(needle);

// One of several conversations a handle matched, as the refusal names it.
export const candidateOf = (entry: PersistedAgent): { id: string; title?: string; status: string; updatedAt: number } => ({
    id: entry.id,
    ...present({ title: entry.social.title?.text }),
    status: endingStatus(entry.ending),
    updatedAt: entry.updatedAt,
});

// Turns fuzzy candidates into a resolution: one hit is `found`, several are `ambiguous` and named rather than picked.
// Ranked newest first before truncating to `AMBIGUITY_LIMIT`.
const narrowed = (candidates: readonly PersistedAgent[]): HandleResolution | undefined => {
    const first = candidates[0];
    if (first === undefined) {
        return undefined;
    }
    if (candidates.length === 1) {
        return { kind: "found", entry: first };
    }
    const ranked = [...candidates].sort((left, right) => right.updatedAt - left.updatedAt);
    return { kind: "ambiguous", candidates: ranked.slice(0, AMBIGUITY_LIMIT) };
};

// The session prefix a handle spells, if it spells one: eight hex digits or more, as logs and the history list shorten a
// session id, or a terminal's name, which the runtime takes from the first eight (terminals/agent-126a7bc4-%551.log).
const SESSION_PREFIX = /^[0-9a-f]{8}(?:-[0-9a-f-]*)?$/u;
const TERMINAL = /^agent-([0-9a-f]{8})(?:-%\d+(?:\.log)?)?$/u;
const sessionPrefixOf = (handle: string): string | undefined => TERMINAL.exec(handle)?.[1] ?? (SESSION_PREFIX.test(handle) ? handle : undefined);

const inSession = (deps: FleetRecallDeps, entry: PersistedAgent, prefix: string): boolean =>
    entry.sessionId?.startsWith(prefix) === true || deps.conversations.sessionIdOf(entry.id)?.startsWith(prefix) === true;

export const resolveHandle = (deps: FleetRecallDeps, handle: string): HandleResolution => {
    const wanted = handle.trim();
    if (wanted === "") {
        return { kind: "unknown" };
    }
    const entries = allEntries(deps);
    const exact = exactly(deps, entries, wanted);
    if (exact !== undefined) {
        return { kind: "found", entry: exact };
    }
    const prefix = sessionPrefixOf(wanted);
    const needle = foldOf(wanted);
    return (
        (prefix === undefined ? undefined : narrowed(entries.filter((entry) => inSession(deps, entry, prefix)))) ??
        narrowed(entries.filter((entry) => entry.id.startsWith(wanted))) ??
        narrowed(entries.filter((entry) => titled(entry, needle))) ?? { kind: "unknown" }
    );
};

// Why a handle is not a conversation the caller may start a turn on: no such one, several, the caller's own, or an archived one.
export interface TargetRefusal {
    readonly ok: false;
    readonly status: 400 | 404 | 409;
    readonly message: string;
    readonly candidates?: readonly PersistedAgent[];
}

/** The conversation a handle names, or why the caller (`from`) cannot act on it; `words` says the two refusals that depend on the act. */
export const targetOf = (
    deps: FleetRecallDeps,
    from: string | undefined,
    handle: string,
    words: { readonly self: string; readonly archived: (id: string) => string },
): PersistedAgent | TargetRefusal => {
    const resolved = resolveHandle(deps, handle);
    if (resolved.kind === "ambiguous") {
        const { candidates } = resolved;
        return { ok: false, status: 409, message: `\`${handle}\` matches ${candidates.length} conversations; name one of them.`, candidates };
    }
    if (resolved.kind === "unknown") {
        return { ok: false, status: 404, message: `No conversation answers to \`${handle}\`. Search for one with \`agents find "<text>"\`.` };
    }
    const { entry } = resolved;
    if (entry.id === from) {
        return { ok: false, status: 400, message: words.self };
    }
    return entry.archivedAt === undefined ? entry : { ok: false, status: 409, message: words.archived(entry.id) };
};

// One roster row: enough to pick the right conversation without scrolling. Everything heavier (diff, record, failure
// detail) is `agents show`.
export interface FleetRow {
    readonly id: string;
    readonly title?: string;
    readonly status: string;
    readonly provider: string;
    readonly model?: string;
    readonly branch?: string;
    readonly turns?: number;
    readonly updatedAt: number;
    readonly archived: boolean;
    // True while a turn is in flight; `status` alone cannot say, it holds `interrupted` throughout a running turn.
    readonly running: boolean;
    readonly repos: readonly string[];
    // Who answers for it, and who asked for its first turn (an email, `token:<label>`, `agent:<parent id>`); either
    // may be absent, both for a wake nobody has claimed.
    readonly owner?: SessionOwner;
    readonly startedBy?: string;
    // Why this row matched a search; absent on a roster read, and when the title itself was the match. `via` marks a
    // line it did rather than said: a tool call, a question card, a notice, a run.
    readonly snippet?: QuotedLine;
    // Held work found no longer merging into the line it lands on (fleet-overlap.ts); absent while it merges.
    readonly drift?: FleetDriftRow;
    // On `--touching`: the paths under the one asked about it has changed and not landed, the first few, and how many.
    readonly touching?: { readonly paths: readonly string[]; readonly count: number };
    // What its last turn's closing said it left undone and nobody has carried on or set aside (conversations/left-open/).
    readonly leftOpen?: readonly string[];
}

const rowOf = (deps: FleetRecallDeps, entry: PersistedAgent, snippet?: QuotedLine, touching?: readonly string[]): FleetRow => ({
    id: entry.id,
    // Projected status when available, matching the board, so the CLI and fleet view never disagree.
    status: deps.agents.get(entry.id)?.status ?? endingStatus(entry.ending),
    provider: entry.profile.provider,
    updatedAt: entry.updatedAt,
    archived: entry.archivedAt !== undefined,
    running: deps.conversations.running(entry.id),
    repos: reposOf(entry).map((repo) => repo.repo),
    turns: entry.totals.turns,
    ...present({
        title: entry.social.title?.text,
        model: entry.profile.model,
        branch: entry.placement.kind === "worktree" ? entry.placement.branch : undefined,
        owner: entry.social.owner,
        startedBy: entry.identity.startedBy,
        snippet,
        drift: fleetDriftRow(entry),
        touching: touching === undefined ? undefined : { paths: touching.slice(0, TOUCHING_SHOWN), count: touching.length },
        leftOpen: leftOpenAsks(entry.leftOpen)?.items.map((item) => (item.kind === undefined ? item.text : `${item.kind}: ${item.text}`)),
    }),
});

export interface RosterOptions {
    // Include the archive; off by default, matching the board's live-only view.
    readonly all?: boolean;
    readonly limit?: number;
    // Only conversations whose composition includes this repo.
    readonly repo?: string;
    // Only conversations a member answers for, by any part of their address (`ania` finds ania@example.com).
    readonly owner?: string;
    // Only conversations that changed this workspace-relative path, or anything under it, and have not landed it.
    readonly touching?: string;
    // Only conversations stopped with work never landed, idle since before this instant (fleet-left-off.ts).
    readonly unlandedBefore?: number;
    // Only conversations whose last turn said it left work undone that nobody has carried on or set aside.
    readonly leftOpen?: boolean;
}

const ROSTER_LIMIT = 30;

const ownedBy = (entry: PersistedAgent, owner: string | undefined): boolean =>
    owner === undefined || (entry.social.owner !== undefined && foldOf(entry.social.owner.email).includes(foldOf(owner)));

// Entries for a roster or search, newest activity first: live only unless `all`, scoped to `repo` and `owner` when
// given.
const scopedEntries = (deps: FleetRecallDeps, options: RosterOptions): PersistedAgent[] =>
    allEntries(deps)
        .filter(
            (entry) =>
                (options.all === true || entry.archivedAt === undefined) &&
                (options.repo === undefined || reposOf(entry).some((repo) => repo.repo === options.repo)) &&
                (options.unlandedBefore === undefined || stoppedUnlanded(deps, entry, options.unlandedBefore)) &&
                (options.leftOpen !== true || leftOpenAsks(entry.leftOpen) !== undefined) &&
                ownedBy(entry, options.owner),
        )
        .sort((left, right) => right.updatedAt - left.updatedAt);

// One page of a roster or search, and how many rows the whole answer holds: a page cut at its limit says so, rather than
// reading as the whole fleet. `keeps` drops what the caller may not read before the page is cut, so the count is theirs.
export interface FleetPage {
    readonly rows: readonly FleetRow[];
    readonly total: number;
}

type Keeps = (id: string) => boolean;
const keepsAll: Keeps = () => true;

export const fleetRosterPage = (deps: FleetRecallDeps, options: RosterOptions = {}, keeps: Keeps = keepsAll): FleetPage => {
    // Read once off the index in memory (conversations/files-in-flight.ts): who holds the path, and what of it.
    const touching = options.touching === undefined ? undefined : (deps.inFlight?.touching(options.touching) ?? new Map<string, readonly string[]>());
    const entries = scopedEntries(deps, options).filter((entry) => keeps(entry.id) && (touching === undefined || touching.has(entry.id)));
    return { rows: entries.slice(0, options.limit ?? ROSTER_LIMIT).map((entry) => rowOf(deps, entry, undefined, touching?.get(entry.id))), total: entries.length };
};

export const fleetRoster = (deps: FleetRecallDeps, options: RosterOptions = {}): readonly FleetRow[] => fleetRosterPage(deps, options).rows;

// Searches the fleet's phrase index once rather than per conversation, deeds included: what an agent hunts for is as
// often a command or a path it ran as a sentence. A title match counts too, with no snippet: the title is already on
// the row.
export const fleetSearchPage = async (
    deps: FleetRecallDeps,
    query: string,
    options: RosterOptions = {},
    keeps: Keeps = keepsAll,
): Promise<FleetPage> => {
    const term = searchTermOf(query);
    const said = await deps.saidIndex.search(term, "conversation", false, { deeds: true });
    const named = (entry: PersistedAgent): boolean => entry.social.title !== undefined && matchOf(entry.social.title.text, term, false) !== undefined;
    // The words together first, then the conversations that hold them all but apart; newest first within each.
    const { together = [], apart = [] } = Object.groupBy(
        scopedEntries(deps, options).filter((entry) => keeps(entry.id) && (named(entry) || said.has(entry.id))),
        (entry) => (!named(entry) && said.get(entry.id)?.apart === true ? "apart" : "together"),
    );
    const matched = [...together, ...apart];
    const shown = matched.slice(0, options.limit ?? ROSTER_LIMIT).map((entry) => ({ entry, evidence: named(entry) ? undefined : said.get(entry.id) }));
    const quotes = await quoted(
        deps.saidIndex,
        term,
        false,
        shown.flatMap(({ evidence }) => evidence ?? []),
    );
    return { rows: shown.map((row) => rowOf(deps, row.entry, row.evidence && quotes.get(row.evidence))), total: matched.length };
};

// One repo of a conversation's work. `landed` is the registry's one-way flag, free to read; the counts come from git
// and may be absent (a retired checkout, a pruned branch) without failing the whole answer.
export interface FleetRepo {
    readonly repo: string;
    readonly base: string;
    readonly landed: boolean;
    readonly landedAt?: number;
    readonly files?: number;
    readonly additions?: number;
    readonly deletions?: number;
    // How many of `files` are lockfiles or built files, whose lines the two counts leave out.
    readonly generated?: number;
    // Reason git could not answer, when the counts above are absent.
    readonly unavailable?: string;
}

// Counted by the card's own totaller, so a recall and the board say one number; its package tally is not asked for.
const statOf = (changes: readonly GitChange[]): Pick<FleetRepo, "files" | "additions" | "deletions" | "generated"> => {
    const { files, insertions, deletions, generated } = diffStatOf(changes, [], "root");
    return { files, additions: insertions, deletions, ...present({ generated }) };
};

const repoStates = async (deps: FleetRecallDeps, entry: PersistedAgent, diff: boolean): Promise<readonly FleetRepo[]> =>
    Promise.all(
        reposOf(entry).map(async (composed): Promise<FleetRepo> => {
            const landed = {
                repo: composed.repo,
                base: composed.base,
                landed: composed.landedAt !== undefined,
                ...present({ landedAt: composed.landedAt }),
            };
            if (!diff || !isIsolated(entry)) {
                return landed;
            }
            try {
                // Git's own totals: a recall shows sums, which never needed the review's per-row code counts.
                return { ...landed, ...statOf(await agentRepoChanges(deps.agentWorktrees, entry, composed, "cumulative")) };
            } catch (error) {
                return { ...landed, unavailable: errorMessage(error) };
            }
        }),
    );

// The digest: what was asked and the reply that closed each request, and the last notice (how it ended), each clamped.
// The full record is one flag away, `--transcript`.
const DIGEST_CHARS = 240;
const DIGEST_PROMPTS = 3;

export interface FleetDigest {
    readonly messages: number;
    readonly turns: readonly FleetTurn[];
    // The opening prompts and the last thing said, for the `agents` of a runner or a contact from before `turns`.
    readonly asked: readonly string[];
    readonly lastSaid?: string;
    readonly lastNotice?: string;
    // When the last notice came (its row's own stamp, absent on rows recorded before rows were stamped), when the turn
    // it came in was sent, and how many messages were recorded after it: a refusal from five turns ago read as the
    // conversation's present state otherwise. Both clocks, since a turn can run for hours before its notice: a refusal
    // eight hours into a turn sent at 01:20 was read as dating from 05:40, and blamed for a four-hour sleep (2026-11-19).
    readonly lastNoticeAt?: number;
    readonly lastNoticeSentAt?: number;
    readonly sinceLastNotice?: number;
    // Where the last long turn's time went (its `timeSpent` row, time/turn-time.ts), kept apart from the notice that
    // says how it ended.
    readonly lastTime?: string;
}

// The row a long turn ends on to say where its time went: never "how it ended", which the notices before it say.
const timeRow = (row: TranscriptRow): boolean => row.noticeCode?.code === "timeSpent";

const noticeAge = (messages: readonly TranscriptRow[]): Pick<FleetDigest, "lastNoticeAt" | "lastNoticeSentAt" | "sinceLastNotice"> => {
    const at = messages.findLastIndex((row) => row.role === "notice" && !timeRow(row) && row.text.trim() !== "");
    if (at === -1) {
        return {};
    }
    const sentAt = messages.slice(0, at).findLast((row) => row.sentAt !== undefined)?.sentAt;
    return present({ lastNoticeAt: messages[at]?.openedAt, lastNoticeSentAt: sentAt, sinceLastNotice: messages.length - at - 1 });
};

const digestOf = (messages: readonly TranscriptRow[]): FleetDigest => {
    const spoken = (role: TranscriptRow["role"], keep: (row: TranscriptRow) => boolean = () => true): string[] =>
        messages.filter((row) => row.role === role && keep(row)).flatMap((row) => (oneLine(row.text) === "" ? [] : [oneLine(row.text, DIGEST_CHARS)]));
    return {
        messages: messages.length,
        turns: fleetTurns(messages),
        asked: spoken("user").slice(0, DIGEST_PROMPTS),
        ...present({
            lastSaid: spoken("assistant").at(-1),
            lastNotice: spoken("notice", (row) => !timeRow(row)).at(-1),
            lastTime: spoken("notice", timeRow).at(-1),
        }),
        ...noticeAge(messages),
    };
};

// What its spend figures are worth. `unrecorded`: it ran turns or used tools, yet no turn of it reported a token or a
// cent (a turn that failed, or that a restart cut, before its usage arrived; a runtime that reports none), so the zeros
// are not a measurement and are not printed as one. `unpriced`: tokens were counted, but its provider names no price.
export type FleetUsage = "recorded" | "unpriced" | "unrecorded";

// Everything about one conversation, assembled into a single answer.
export interface FleetRecall extends FleetRow {
    readonly harness: string;
    readonly effort?: string;
    readonly account?: string;
    readonly sessionId?: string;
    readonly runner?: string;
    readonly worktree?: string;
    readonly record: string;
    // Lifetime spend with the running turn's so far, as the board shows it. Input is uncached input only: cache reads
    // and writes are not in it, which is why a long Claude conversation shows a few hundred.
    readonly costUsd: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly usage: FleetUsage;
    // Turns whose spend was counted with no price, so `costUsd` is a lower bound (#74); absent when none.
    readonly unpricedTurns?: number;
    readonly toolUses?: number;
    readonly subagents?: number;
    readonly createdAt: number;
    readonly archivedAt?: number;
    readonly failure?: string;
    readonly failureCode?: string;
    readonly limitResetsAt?: number;
    readonly landedSubject?: string;
    // Where its last turn put work besides its branch (AgentSummary.reach); absent when it all stayed there.
    readonly reach?: TurnReach;
    // What is live or holding it right now; absent for a conversation at rest.
    readonly now?: FleetNow;
    // The files it changed and has not landed, who else is changing them, and a drift from its line (fleet-overlap.ts).
    readonly overlap?: FleetOverlap;
    // For a land refused on conflicts: whose landed work each clashing file met (fleet-overlap.ts); read with the diff.
    readonly refusedBy?: readonly FleetRefusedBy[];
    readonly repoStates: readonly FleetRepo[];
    readonly digest: FleetDigest;
}

export interface RecallOptions {
    // Off skips the git spawns; answers from the registry alone, without per-repo file counts.
    readonly diff?: boolean;
}

const shown = (failure: string | undefined): string | undefined => (failure === undefined ? undefined : readableProviderText(failure));

// The last turn's failure as the board reports it, a spent allowance under the rate limit's own code.
const failureOf = (ending: Ending): Pick<FleetRecall, "failure" | "failureCode" | "limitResetsAt"> => {
    switch (ending.kind) {
        // Read as words here too, so a card that failed before the turn's own frame was cleaned reads the same.
        case "failed":
            return present({ failure: shown(ending.failure), failureCode: ending.code });
        case "limited":
            return present({ failure: shown(ending.failure), failureCode: "rate_limit", limitResetsAt: ending.resetsAt });
        default:
            return {};
    }
};

// The entry's totals are written once per turn, at its settle; the board's summary adds the running turn's so far.
const spendOf = (
    deps: FleetRecallDeps,
    entry: PersistedAgent,
): Pick<FleetRecall, "costUsd" | "inputTokens" | "outputTokens" | "toolUses" | "usage" | "unpricedTurns"> => {
    const live = deps.agents.get(entry.id);
    const { totals } = entry;
    const costUsd = Math.max(totals.costUsd, live?.costUsd ?? 0);
    const inputTokens = Math.max(totals.inputTokens, live?.inputTokens ?? 0);
    const outputTokens = Math.max(totals.outputTokens, live?.outputTokens ?? 0);
    const toolUses = Math.max(totals.toolUses, live?.toolUses ?? 0);
    const counted = inputTokens + outputTokens > 0;
    const ran = totals.turns > 0 || toolUses > 0;
    const usage: FleetUsage = costUsd > 0 ? "recorded" : counted ? "unpriced" : ran ? "unrecorded" : "recorded";
    return { costUsd, inputTokens, outputTokens, toolUses, usage, ...present({ unpricedTurns: totals.unpricedTurns }) };
};

// A spawned child whose next turn waits to start (for memory, a seat, the owner): its parent's roster row says what for.
const waitingChild = (deps: Pick<FleetRecallDeps, "conversations">, id: string): string | undefined => {
    const row = deps.conversations.holdings(ROSTER).get(id);
    return row?.kind === "spawned" && row.status === "pending" ? row.summary : undefined;
};

export const fleetRecall = async (
    deps: FleetRecallDeps,
    entry: PersistedAgent,
    historyRoot: string,
    options: RecallOptions = {},
): Promise<FleetRecall> => {
    const [repos, messages, refusedBy] = await Promise.all([
        repoStates(deps, entry, options.diff !== false),
        deps.transcripts.rows(entry).catch((): TranscriptRow[] => []),
        // who landed the other side is an aid to reading a refusal; git failing to say leaves it out.
        options.diff === false ? undefined : fleetRefusedBy(deps, entry).catch(() => undefined),
    ]);
    const { placement, totals } = entry;
    const row = rowOf(deps, entry);
    return {
        ...row,
        harness: entry.profile.harness,
        record: transcriptFile(historyRoot, entry.id),
        ...spendOf(deps, entry),
        subagents: totals.subagents,
        createdAt: entry.createdAt,
        ...present({
            effort: entry.profile.effort,
            account: entry.profile.account,
            // Live session id, not the persisted column, which lags for a running first turn.
            sessionId: deps.conversations.sessionIdOf(entry.id),
            runner: placement.kind === "worktree" ? placement.runner : undefined,
            worktree: placement.kind === "worktree" ? deps.agentWorktrees.conversationDir(entry.id) : undefined,
            archivedAt: entry.archivedAt,
            landedSubject: entry.landing.message?.subject,
            reach: entry.reach,
            now: fleetNow(deps.agents.get(entry.id), deps.conversations.state(entry.id), row.running, waitingChild(deps, entry.id)),
            overlap: fleetOverlapOf(deps, entry),
            refusedBy,
        }),
        ...failureOf(entry.ending),
        repoStates: repos,
        digest: digestOf(messages),
    };
};
