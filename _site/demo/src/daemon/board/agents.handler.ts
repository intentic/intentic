import { leftOpenForYou } from "@intentic/sandbox-contract/schemas/agents";
import { subagentTranscriptFor } from "../../fixture/subagentTranscripts";
import { homeSandboxOf } from "../../fixture/home/sandboxAt";
import { documentsFor } from "../../fixture/transcripts";
import { copyAgentIgnored, fileDiff } from "../../fixture/workspace";
import {
    archiveAgents,
    archivedAgents,
    assignAgent,
    discardAgent,
    keepWarmAgent,
    land,
    purgeArchive,
    reactToAgent,
    requestLand,
    searchAgents,
    setBreakPolicy,
    settleAgent,
    stopFamily,
    stopJob,
    stopWatching,
    unarchiveAgents,
} from "./cards";
import { conflictsOf, deleteScratch, historyOf, includeScratch, reviewOf } from "./review";
import { clearHistory, editedTranscript, ownHome, placeLine, startOver, toolChildren } from "./transcriptEdits";
import { draftDoors } from "./drafts";
import { dropQueuedFix, queuedFixes, queueFix } from "./queuedFixes";
import { agentAnswer, amendAgent, boardAgents, heldApprovals, homeDoors, OWNER, patchAgent, roster } from "./roster";
import { landedUpdates, redoLanded, undoLanded } from "./undo";
import { DEMO_SYSTEM_PROMPT } from "../account/settings";
import { type Doors, okAfter } from "../doors";

export const agentsDoors = {
    // `held` mirrors /automations/pending's approval queue, projected onto the board.
    list: (_input, call) => ({ agents: boardAgents(homeSandboxOf(call.url)), rev: roster.rev, held: heldApprovals() }),
    archived: () => ({ agents: archivedAgents(), rev: roster.rev, held: [] }),
    search: ({ query, caseSensitive }, call) => searchAgents(query, caseSensitive === true, homeSandboxOf(call.url)),
    seenAll: () => ({ agents: boardAgents(), rev: roster.rev, held: heldApprovals() }),
    // The recorded delta with this page load's presses on it: scratch carried or deleted, settled work absorbed.
    diff: ({ id }) => reviewOf(id),
    conflicts: ({ id }) => conflictsOf(id),
    history: ({ id }) => historyOf(id),
    includeScratch: ({ id, repo, paths }) => okAfter(() => includeScratch(id, repo, paths)),
    deleteScratch: ({ id, repo, paths }) => okAfter(() => deleteScratch(id, repo, paths)),
    // The demo strands no clone, so there is nothing to fold or move.
    settleClone: () => ({ ok: true as const }),
    copyIgnored: ({ id, repo, paths }) => {
        copyAgentIgnored(id, repo, paths);
        return { ok: true as const };
    },
    // A card that is not mid-turn reads its transcript instead of attaching.
    transcript: ({ id }, call) => editedTranscript(id, homeSandboxOf(call.url)),
    toolChildren: (input, call) => toolChildren(input, homeSandboxOf(call.url)),
    place: (input, call) => placeLine(input, homeSandboxOf(call.url)),
    startFresh: ({ id }) => startOver(id, `asked`),
    newTopic: ({ id }) => startOver(id, `topic`),
    clearHistory: ({ id }, call) => clearHistory(id, homeSandboxOf(call.url)),
    startFreshHome: () => startOver(ownHome(), `asked`),
    clearHomeHistory: (_input, call) => clearHistory(ownHome(), homeSandboxOf(call.url)),
    documents: ({ id }) => ({ paths: documentsFor(id) }),
    // The checkout agent's in-process subagents, read as transcripts of their own from its tray and its cards.
    subagentTranscript: ({ subagentId }) => subagentTranscriptFor(subagentId),
    systemPrompt: () => DEMO_SYSTEM_PROMPT,
    fileDiff: ({ repo, path }) => fileDiff(repo, path),
    fileDiffs: ({ repo, paths }) => ({ diffs: paths.map((path) => ({ diff: fileDiff(repo, path) })) }),
    rename: ({ id, title }) => agentAnswer(patchAgent(id, { title })),
    seen: ({ id }) => agentAnswer(patchAgent(id, { seenAt: Date.now() })),
    ...draftDoors,
    ...homeDoors,
    // As the daemon does for a client keeping its words to itself: records since when a composer held them.
    unsent: ({ id, at }) => agentAnswer(amendAgent(id, ({ unsentAt: _cleared, ...card }) => (at === null ? card : { ...card, unsentAt: at }))),
    react: reactToAgent,
    // As the registry does for the reader: their own answer to how much of it reaches them, `null` back to the default.
    notify: ({ id, level }) =>
        agentAnswer(
            amendAgent(id, ({ notify: held, ...card }) => {
                const others = (held ?? []).filter((choice) => choice.email !== OWNER.email);
                const notify = level === null ? others : [...others, { email: OWNER.email, level, at: Date.now() }];
                return notify.length === 0 ? card : { ...card, notify };
            }),
        ),
    tellWhenDone: ({ id, on }) =>
        agentAnswer(
            amendAgent(id, ({ tellWhenDone: _held, ...card }) => (on ? { ...card, tellWhenDone: [OWNER.email.toLowerCase()] } : card)),
        ),
    assign: assignAgent,
    // As the registry does: `null` clears the conversation's own answer back to the sandbox's.
    autoLand: ({ id, autoLand }) =>
        agentAnswer(amendAgent(id, ({ autoLand: _held, ...card }) => (autoLand === null ? card : { ...card, autoLand }))),
    // As the registry does: the named items off what the last turn left open (all when none is named), and the card out
    // of Attention once none that waits on its reader is left.
    setAsideLeftOpen: ({ id, items }) =>
        agentAnswer(
            amendAgent(id, ({ leftOpen: held, ...card }) => {
                const [first, ...rest] = items === undefined ? [] : (held?.items ?? []).filter((item) => !items.includes(item.id));
                const leftOpen = first === undefined ? undefined : { at: held?.at ?? Date.now(), run: held?.run ?? ``, items: [first, ...rest] };
                return { ...card, leftOpen, attention: { ...card.attention, leftOpen: leftOpenForYou(leftOpen).length > 0 } };
            }),
        ),
    // As the daemon does: the mark on, or off, each card named, worn as its own (a subagent following its parent's is the
    // real registry's to draw).
    autoApprove: ({ ids, on }) => ({
        agents: ids.map((id) => agentAnswer(amendAgent(id, ({ autoApprove: _held, ...card }) => (on ? { ...card, autoApprove: `own` } : card)))),
    }),
    // As the daemon does: the conversation's own answer to whether it goes ahead without asking, or none (null) to follow
    // the guardrails again; Guardrails lists each one as an exception to the posture.
    proceed: ({ id, proceed }) =>
        agentAnswer(amendAgent(id, ({ proceedWithoutAsking: _held, ...card }) => (proceed === null ? card : { ...card, proceedWithoutAsking: proceed }))),
    avoidAccount: ({ id, account, avoid }) =>
        agentAnswer(
            amendAgent(id, ({ avoidAccounts = [], ...card }) => {
                const others = avoidAccounts.filter((key) => key !== account);
                const next = avoid ? [...others, account] : others;
                return next.length === 0 ? card : { ...card, avoidAccounts: next };
            }),
        ),
    breakPolicy: setBreakPolicy,
    keepWarm: keepWarmAgent,
    stopJob,
    stopWatching,
    stopFamily,
    land: ({ id }) => {
        redoLanded(id);
        return land(id);
    },
    landedUpdates,
    undo: undoLanded,
    requestLand: ({ id }) => requestLand(id),
    settle: ({ id }) => settleAgent(id),
    // A conflict's fix pressed mid-turn, asked once the turn is over (queuedFixes.ts).
    queueFix: ({ id }) => queueFix(id),
    queuedFixes: () => queuedFixes(),
    dropQueuedFix: ({ id, fix }) => okAfter(() => dropQueuedFix(id, fix)),
    discard: ({ id }) => discardAgent(id),
    archive: archiveAgents,
    unarchive: unarchiveAgents,
    purge: purgeArchive,
} satisfies Doors<`agents`>;
