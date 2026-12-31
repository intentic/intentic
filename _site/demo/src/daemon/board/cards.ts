import type { AgentStopAnswer, AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type AgentSearchResult, matchOf, type MatchSnippet, quoteOf, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { isTurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { SandboxHandlerInput, SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { refuse } from "@intentic/contract-serve";
import { reopen } from "../git/gitIndex";
import { inTime, PACE, paced } from "../git/pace";
import { discardReview, refuseWhileRunning, settleReview } from "./review";
import { landAgentDelta, landedPaths, sessions } from "../../fixture/workspace";
import type { HomeSandbox } from "../../fixture/home/sandboxes";
import { withChat } from "../../fixture/chats/chatFacts";
import { agentAnswer, broadcastRoster, listeners, OWNER, patchAgent, roster, STARTED_AT } from "./roster";
import { vastArchive, vastMatches } from "../../fixture/vast";
import { demoMode } from "../../mode";
import { releaseAfter, rerunNext } from "./queue";
import { sealedFromCaller } from "../seal/sealWorld";
import { editedTranscript } from "./transcriptEdits";

// The card verbs: the mutations the board's menu, the chat's controls and the search field make on one agent's card.

// Moves the agent's delta into the main tree on success (fixture/workspace.ts) and broadcasts
// `workspaceChanged`; on failure, flips the card to conflict with the check's report.
export const land = (id: string): ReturnType<typeof bringIn> | Promise<ReturnType<typeof bringIn>> => {
    if (!paced) {
        return bringIn(id);
    }
    patchAgent(id, { status: `landing`, landingSince: Date.now(), landedMessage: undefined, landedMessageDraft: undefined });
    return inTime(PACE.land, () => {
        const result = bringIn(id);
        if (result.landed) {
            describeLanded(id);
        }
        return result;
    });
};

// The landed work's commit message, written while the page watches: one model asked, which answers (landed-subject.ts).
const describeLanded = (id: string): void => {
    const startedAt = Date.now();
    const step = { provider: `claude`, model: `claude-haiku-4-5`, at: startedAt };
    patchAgent(id, { landedMessageDraft: { startedAt, steps: [{ ...step, status: `asking` }] } });
    void inTime(PACE.message, () => {
        const title = roster.agents.find((agent) => agent.id === id)?.title ?? `landed work`;
        const ms = Date.now() - startedAt;
        patchAgent(id, {
            landedMessage: { subject: `feat: ${title.charAt(0).toLowerCase()}${title.slice(1)}` },
            landedMessageDraft: { startedAt, steps: [{ ...step, status: `answered`, ms }], outcome: `written`, finishedAt: startedAt + ms },
        });
    });
};

const bringIn = (id: string): ReturnType<typeof landAgentDelta> => {
    const result = landAgentDelta(id);
    if (!result.landed) {
        patchAgent(id, {
            status: `conflict`,
            updatedAt: Date.now(),
            attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: true },
        });
        return result;
    }
    // A collaborator's ask to land is answered by the land itself, as the registry clears it.
    patchAgent(id, {
        status: `landed`,
        landingSince: undefined,
        updatedAt: Date.now(),
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        landRequested: undefined,
        undoable: true,
    });
    const paths = landedPaths(id);
    reopen(paths);
    for (const listener of listeners) {
        listener({ kind: `workspaceChanged`, paths });
    }
    releaseAfter(id);
    return result;
};

// One answer per ending, as the daemon stores it: `null` clears the override back to the sandbox-wide policy.
// Real, not a stub, so the chat's own control and the card's menu behave here exactly as they do against a daemon.
export const setBreakPolicy = ({ id, ending, policy }: SandboxHandlerInput<`agents`, `breakPolicy`>): AgentSummary => {
    if (policy !== null && !isTurnBreakPolicy(ending, policy)) {
        return agentAnswer(undefined);
    }
    const key = { limit: `limitPolicy`, outage: `outagePolicy`, stopped: `stopPolicy`, memory: `memoryPolicy`, memoryKill: `memoryKillPolicy` }[ending];
    const answered = patchAgent(id, { [key]: policy ?? undefined });
    // The limit's answer is also whether the held turn goes at the reset, unless a Continue is booked in its place.
    if (ending !== `limit` || answered?.limitHeld !== true || (answered.queue?.items.length ?? 0) > 0) {
        return agentAnswer(answered);
    }
    return agentAnswer(patchAgent(id, { next: rerunNext(answered) }));
};

// Cut where the real daemon cuts a hold, so the demo never promises longer than a cache could honestly be kept.
export const keepWarmAgent = ({ id, until }: SandboxHandlerInput<`agents`, `keepWarm`>): AgentSummary => {
    if (until === null) {
        return agentAnswer(patchAgent(id, { keepWarm: undefined }));
    }
    const now = Date.now();
    const cache = roster.agents.find((agent) => agent.id === id)?.promptCache;
    if (cache?.keepableUntil === undefined || cache.at + cache.ttlMs <= now) {
        return refuse(`The cache is already cold: keeping it warm now would pay the whole re-read up front.`, 409);
    }
    return agentAnswer(patchAgent(id, { keepWarm: { since: now, until: Math.min(until, cache.keepableUntil), refreshes: 0 } }));
};

// The demo's own reader is Ada (the session this daemon mints), so a press here joins or leaves her from the chip,
// exactly as the real one attributes a mark to the verified caller rather than to anything the browser sent.
export const reactToAgent = ({ id, emoji, on }: SandboxHandlerInput<`agents`, `react`>): AgentSummary => {
    const agent = roster.agents.find((candidate) => candidate.id === id);
    if (agent === undefined) {
        return agentAnswer(undefined);
    }
    const me = { email: OWNER.email, ...(OWNER.name === undefined ? {} : { name: OWNER.name }), at: Date.now() };
    // Only the pressed emoji is rewritten: her marks on the other chips are not what this press was about.
    const held = agent.reactions ?? [];
    const opened = on && !held.some((chip) => chip.emoji === emoji) ? [...held, { emoji, by: [] }] : held;
    const marked = opened.map((chip) => {
        if (chip.emoji !== emoji) {
            return chip;
        }
        const without = chip.by.filter((who) => who.email !== OWNER.email);
        return { ...chip, by: on ? [...without, me] : without };
    });
    const reactions = marked.filter((chip) => chip.by.length > 0);
    return agentAnswer(patchAgent(id, reactions.length > 0 ? { reactions } : { reactions: undefined }));
};

// Changes hands as the real route does: a name is known only for the reader's own address; anyone else is an address
// until presence says otherwise.
export const assignAgent = ({ id, to }: SandboxHandlerInput<`agents`, `assign`>): AgentSummary => {
    const address = to.trim().toLowerCase();
    if (address === ``) {
        return refuse(`An address is required.`, 400);
    }
    const name = address === OWNER.email.toLowerCase() ? OWNER.name : undefined;
    return agentAnswer(patchAgent(id, { owner: { email: address, ...(name === undefined ? {} : { name }), since: Date.now() } }));
};

// The conversations put away this page load, newest first: the archive's whole record, as the registry keeps it.
// The vast recording opens with a year of them (fixture/vast.ts).
const archived: AgentSummary[] = demoMode.id === `vast` ? vastArchive(STARTED_AT) : [];
export const archivedAgents = (): AgentSummary[] => archived.map(withChat);

// Refused for a running card, as the daemon refuses to release a copy a turn is writing to: it stays on the board with
// the reason, rather than the press reading as silence. A card already stopping is taken, as the daemon takes it once
// the stop has wound down (archive-press.ts); the demo's stops have nothing to wind down.
export const archiveAgents = ({ ids }: SandboxHandlerInput<`agents`, `archive`>): SandboxHandlerOutput<`agents`, `archive`> => {
    const archivedAt = Date.now();
    const moved: AgentSummary[] = [];
    const failed: SandboxHandlerOutput<`agents`, `archive`>[`failed`] = [];
    for (const agent of roster.agents.filter((candidate) => ids.includes(candidate.id))) {
        if (agent.status === `running`) {
            failed.push({ id: agent.id, reason: `A turn is running in it.` });
            continue;
        }
        moved.push({ ...agent, archivedAt });
    }
    const leaving = new Set(moved.map((agent) => agent.id));
    roster.agents = roster.agents.filter((agent) => !leaving.has(agent.id));
    archived.unshift(...moved);
    broadcastRoster();
    // Answers `moved`/`failed`, the daemon's own shape (AgentsArchivedSchema).
    return { moved, failed, rev: roster.rev };
};

// Back on the board without the filing date, the way the registry returns an entry; an id the archive does not hold is
// simply not moved.
export const unarchiveAgents = ({ ids }: SandboxHandlerInput<`agents`, `unarchive`>): SandboxHandlerOutput<`agents`, `unarchive`> => {
    const moved = archived.filter((agent) => ids.includes(agent.id)).map(({ archivedAt: _filed, ...agent }) => ({ ...agent, updatedAt: Date.now() }));
    for (const agent of moved) {
        archived.splice(
            archived.findIndex((held) => held.id === agent.id),
            1,
        );
    }
    roster.agents = [...moved, ...roster.agents];
    broadcastRoster();
    return { moved, rev: roster.rev };
};

// The whole archive, gone for good: copies, branches and entries.
export const purgeArchive = (): SandboxHandlerOutput<`agents`, `purge`> => {
    const removed = archived.splice(0).map((agent) => agent.id);
    for (const id of removed) {
        discardReview(id);
    }
    return { removed };
};

// Deletes the conversation's copies, branches and entry, wherever it is filed; refused while a turn is writing to it.
export const discardAgent = (id: string): SandboxHandlerOutput<`agents`, `discard`> => {
    refuseWhileRunning(id);
    const onBoard = roster.agents.some((agent) => agent.id === id);
    const filed = archived.findIndex((agent) => agent.id === id);
    if (!onBoard && filed < 0) {
        return refuse(`No such agent.`, 404);
    }
    if (filed >= 0) {
        archived.splice(filed, 1);
    }
    roster.agents = roster.agents.filter((agent) => agent.id !== id);
    discardReview(id);
    broadcastRoster();
    return { ok: true as const };
};

// The review's "Already merged": filed as landed where it was headed, its conflict report cleared, nothing written.
export const settleAgent = (id: string): AgentSummary => {
    refuseWhileRunning(id);
    const now = Date.now();
    settleReview(id, now);
    return agentAnswer(
        patchAgent(id, {
            status: `landed`,
            updatedAt: now,
            attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
            conflictCauses: undefined,
            landRequested: undefined,
        }),
    );
};

// A collaborator's ask, stamped with who asked: the reader this daemon minted the session for.
export const requestLand = (id: string): AgentSummary => {
    const asker: NonNullable<AgentSummary[`landRequested`]> = { email: OWNER.email, at: Date.now() };
    if (OWNER.name !== undefined) {
        asker.name = OWNER.name;
    }
    return agentAnswer(patchAgent(id, { landRequested: asker }));
};

// Every watch, or the one named; nothing else about the conversation changes.
export const stopWatching = ({ id, watchId }: SandboxHandlerInput<`agents`, `stopWatching`>): AgentStopAnswer => {
    const watches = (roster.agents.find((agent) => agent.id === id)?.watches ?? []).filter((watch) => watchId !== undefined && watch.id !== watchId);
    return { ...agentAnswer(patchAgent(id, { watches: watches.length === 0 ? undefined : watches })), stopped: true };
};

// Ends a job the way the daemon's answer reads once it has: stopped by the person, its wait and hand-over over.
export const stopJob = ({ id, jobId }: SandboxHandlerInput<`agents`, `stopJob`>): AgentStopAnswer => ({
    ...agentAnswer(
        patchAgent(id, {
            jobs: roster.agents
                .find((agent) => agent.id === id)
                ?.jobs?.map((job) => {
                    if (job.id !== jobId || job.endedAt !== undefined) {
                        return job;
                    }
                    const { watch: _watch, handed: _handed, ...ended } = job;
                    return { ...ended, endedAt: Date.now(), exitCode: 143, stoppedBy: `person` as const };
                }),
        }),
    ),
    stopped: true,
});

// As the daemon does for a person's Stop all (agents.stopFamily): the card's workflow runs end, its own turn and every
// agent below it at work stop. Naming a run ends only that run and the workers it had at work.
export const stopFamily = ({ id, run }: SandboxHandlerInput<`agents`, `stopFamily`>): SandboxHandlerOutput<`agents`, `stopFamily`> => {
    const card = roster.agents.find((agent) => agent.id === id) ?? refuse(`No such agent.`, 404);
    const runs = (card.scriptRuns ?? []).filter((candidate) => run === undefined || candidate.id === run);
    const kept = (card.scriptRuns ?? []).filter((candidate) => !runs.includes(candidate));
    const working = run === undefined ? roster.agents.filter((agent) => agent.startedBy === `agent:${id}` && agent.status === `running`) : [];
    for (const child of working) {
        patchAgent(child.id, { status: `stopped`, activity: undefined, updatedAt: Date.now() });
    }
    const turn = run === undefined && card.status === `running`;
    patchAgent(id, { scriptRuns: kept.length === 0 ? undefined : kept });
    if (turn) {
        patchAgent(id, { status: `stopped`, activity: undefined });
    }
    return { turn, runs: runs.length, agents: run === undefined ? working.length : runs.reduce((sum, stopped) => sum + stopped.working, 0) };
};

// What a conversation's record says of the words, quoted as the daemon quotes it (sessions/search/search-store.ts): the
// person's own message where one has them, else the agent's, and how many messages do.
const quoted = (id: string, sandbox: HomeSandbox, needle: string, caseSensitive: boolean): MatchSnippet | undefined => {
    const said = editedTranscript(id, sandbox)
        .messages.map((row) => ({
            speaker: row.role === `user` ? (`user` as const) : (`agent` as const),
            text: row.text.replace(/\s+/gu, ` `).trim(),
        }))
        .flatMap((row) => {
            const how = matchOf(row.text, needle, caseSensitive);
            return how === undefined ? [] : [{ ...row, how }];
        });
    const together = said.filter(({ how }) => how === `together`);
    const hits = together.length > 0 ? together : said;
    const best = hits.find(({ speaker }) => speaker === `user`) ?? hits[0];
    return best === undefined
        ? undefined
        : {
              text: quoteOf(best.text, needle, caseSensitive),
              speaker: best.speaker,
              messages: hits.length,
              ...(best.how === `apart` ? { apart: true as const } : {}),
          };
};

export const searchAgents = (query: string, caseSensitive: boolean, sandbox: HomeSandbox): AgentSearchResult => {
    const needle = searchTermOf(query);
    const all = [...roster.agents, ...archived];
    const matches =
        needle.trim() === ``
            ? []
            : demoMode.id === `vast`
              ? vastMatches(all, needle, caseSensitive)
              : all
                  // A conversation sealed from the reader is never found (seal/sealWorld.ts), as the daemon finds none.
                  .filter((agent) => !sealedFromCaller(agent.id))
                  .flatMap((agent) => {
                      const snippet = quoted(agent.id, sandbox, needle, caseSensitive);
                      const titled = matchOf(agent.title ?? ``, needle, caseSensitive) !== undefined;
                      return snippet === undefined ? (titled ? [{ id: agent.id }] : []) : [{ id: agent.id, snippet }];
                  });
    // No phrase index behind this; nothing is ever still being indexed. The archive is searched with the live board.
    return { matches, scanned: roster.agents.length + archived.length, indexing: false };
};

export const searchSessions = (query: string, caseSensitive: boolean): ReturnType<typeof sessions> => {
    const all = sessions(Date.now());
    const needle = searchTermOf(query);
    return needle.trim() === `` ? all : all.filter((session) => matchOf(session.title, needle, caseSensitive) !== undefined);
};
