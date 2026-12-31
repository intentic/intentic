import { useAudience } from "../../app/useAudience";
import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentUndoResult } from "@intentic/sandbox-contract/schemas/agent-undo";
import type { AgentReaction, AgentSpan, AgentSummary, LandMode, LandResult, NotifyLevel } from "@intentic/sandbox-contract/schemas/agents";
import type { AgentRunChoice } from "@intentic/ui";
import type { Conversation } from "../conversations/session/conversation";
import type { ChatAttachment } from "../conversations/transcript/transcript";
import { errands } from "../conversations/run/errands";
import { summonChat, summonTurn } from "../conversations/run/summon";
import { spentUntilOf } from "../conversations/accounts/runServing";
import { reopenBooking, type TurnBooking } from "../conversations/drafts/sendLater";
import { markDraft } from "../conversations/drafts/composerDrafts";
import { useChat } from "../conversations/run/useChat";
import { chipOf } from "../conversations/session/queueCalls";
import { planFixAttempt } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { type AgentFix, fixBase, fixNudge, fixPrompt } from "../fixes/agentFix";
import { transcriptShown } from "../conversations/run/useChat-sessions";
import { offerWords } from "../conversations/drafts/offeredWords";
import { agentTabOf, composingConversation, draftConversation } from "../conversations/panel/useChat-reveal";
import { queryClient } from "../../lib/queryPersistence";
import { projectScope } from "../../app/projectScope";
import { ensureProjectRole, projectRoleId } from "../sandbox/roles/projectRole";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { otherBoxes, refreshAcross } from "../sandbox/live/fleetAcross";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { aimedFromHere, awayAt, whenAnswering } from "../../client/sandbox/wake/sandboxAway";
import { agentBlockers, blockersOf, resolvePrompt, userBlockers } from "../conversations/review/conflictResolution";
import { type AgentStanding, awaitingUser, turnInFlight } from "../agent-status/agentStatus-standing";
import type { FleetAgent } from "./useAgents-fleet";
import { claim, underClaim } from "./useAgents-provisional";
import { useAgents } from "./useAgents";
import { agentSeed, openById, revealConversation, showById } from "./useAgents-actions";
import { agentReviewKeys, archived, registry } from "./useAgents-registry";
import { rpcPrefix, workingReviewKeys } from "../../lib/queryKeys";
import { t } from "@intentic/ui/i18n";

// The fleet's mutations, addressed by agent id: the shared source for the review panel's bindings and the board's
// drag-to-act drops. Land and discard are refused daemon-side while the agent's turn is running, since the worktree is
// that turn's live working state.

// Threaded through every mutation as a trailing optional argument: undefined means the active sandbox, a value means
// the wider board acting on another box's card. Every mutation crosses except `askAgentToResolve`, which sends a
// message through the chat singleton and so never will.
export type AgentReach = string | undefined;

// Where the operations ledger (workbench/operations) files work a person started on one card, so a view that comes back
// to the card finds it still running, or its end. Qualified by box like the board's claims: agent ids are minted per
// daemon, so the same id in another box is another agent.
export const agentWork = (id: string, at: AgentReach = undefined): string => (at === undefined ? `agents/${id}` : `agents/${id}@${at}`);
// A collaborator's ask to land, one press per card however many surfaces offer it (the card, its review page).
export const landRequestWork = (id: string, at: AgentReach = undefined): string => `${agentWork(id, at)}/request-land`;

// How a new agent's opening words go, read as the moment they are sent: as its composer's Send would send them, booked
// for the reopen of an allowance the records call spent (runServing.ts, the one rule both read) rather than into a
// refusal. A model picked while it has no allowance left is how a run is scheduled for later. Undefined sends them now.
const openingBooking = (conversation: Conversation): TurnBooking | undefined => {
    const until = spentUntilOf(conversation.selection.servingState.value, Date.now());
    return until === undefined ? undefined : reopenBooking(until);
};

// `run` is the model a surface's run button stands at (useAgentRunPick: a job's list, or the reader's pick for this run
// alone). Without it the draft opens on whatever the composer last held, which is the reader's chat model and says
// nothing about the job the press starts.
// `opening` answers what the opening message carries for the conversation as a whole: whether its finished work lands by
// itself (a session opened by voice from across the room does not, unless the reader says so on its card), and the files
// staged with it (a composer's Cmd/Ctrl+Enter carrying its chips into the new agent), and whether it works in the owner's
// own tree rather than a worktree of its own (`shared`: a fix to that tree's git state, agentFix.ts). `box` opens it in another of the reader's
// sandboxes instead (a redirect card sending a message where it was meant to go), where this one's open project means nothing.
// `id` is the conversation it opens, for a session whose id says what it is about (startFix). `caret: false` leaves the
// caret where the reader has it, for a prompt that was spoken rather than typed. `inPlace`: the surface that pressed draws
// the composer itself (the phone board's line, BoardAsk.vue), or says what became of the words (a role called on Home,
// WakeListener.vue), so a phone stays where it is.
export const startAgent = (
    prompt?: string,
    actsAs?: string,
    run?: AgentRunChoice,
    opening?: { readonly autoLand?: boolean; readonly files?: readonly ChatAttachment[]; readonly shared?: boolean; readonly box?: string; readonly id?: string; readonly caret?: boolean; readonly inPlace?: boolean },
): string => {
    const conversation = draftConversation(opening?.id);
    if (opening?.box !== undefined) {
        conversation.box.value = opening.box;
    }
    if (run !== undefined) {
        wearRunChoice(conversation, run);
    }
    if (opening?.shared === true) {
        conversation.isolated.value = false;
    }
    if (opening?.autoLand !== undefined) {
        conversation.autoLandDraft.value = opening.autoLand;
    }
    // "New agent", as one action across every surface (board button, chat strip's +, mobile +): summon the tab in every
    // window, put the caret in its composer, and on mobile navigate to it. A press over an untouched draft reuses it
    // instead of minting a second one.
    // A conversation started while a project is open belongs to it: opened there, and, when no role was named,
    // wearing the project's own (projectRole.ts), which fences it to the project rather than only starting it
    // there. A named role is the caller's choice and stands.
    const project = opening?.box === undefined ? projectScope.value : undefined;
    const fitted = actsAs === undefined && project !== undefined ? () => ensureProjectRole(project) : undefined;
    conversation.selection.apply({
        kind: `set`,
        picks: { actsAs: actsAs ?? (project === undefined ? undefined : projectRoleId(project)), startIn: project },
    });
    // The prompt rides the summons, so the turn runs in the window drawing the chat rather than whichever one was
    // clicked (summonTurn).
    if (fitted === undefined && prompt !== undefined) {
        summonTurn(conversation, prompt, opening?.files, openingBooking(conversation), opening?.caret);
        if (opening?.inPlace !== true) {
            revealConversation(conversation);
        }
        return conversation.conversationId;
    }
    if (opening?.inPlace === true) {
        summonComposer(conversation);
    } else {
        showComposer(conversation);
    }
    if (fitted === undefined) {
        return conversation.conversationId;
    }
    // The card exists before the first prompt goes, or the daemon would answer an unknown role with an ordinary
    // chat; a daemon that refuses the card leaves the conversation unpinned rather than pinned to nothing.
    const open = async (send: () => void): Promise<void> => {
        await fitted().catch((error: unknown) => {
            // The turn still goes, unfenced: the one trace of why is this line.
            console.warn(`startAgent: project role for ${project} was refused; the conversation runs unfenced`, error);
            conversation.selection.apply({ kind: `set`, picks: { actsAs: undefined } });
        });
        send();
    };
    if (prompt === undefined) {
        const box = aimedFromHere(undefined);
        // Not once the browser is on another sandbox: the project, and the card for it, are this one's.
        void whenAnswering(box).then(() => (box() === undefined ? open(() => undefined) : undefined));
    } else if (awayAt(undefined)) {
        // Nothing can make the card yet, so the words wait in the new agent's own box, where they are seen and a reload keeps them.
        conversation.draft.value = prompt;
        conversation.attachments.value = (opening?.files ?? []).map(chipOf);
        conversation.held.hold(() => {
            conversation.draft.value = ``;
            conversation.attachments.value = [];
            const booking = openingBooking(conversation);
            void open(() => void (booking === undefined ? conversation.turn.say(prompt, opening?.files) : conversation.turn.schedule(prompt, booking, opening?.files)));
        });
    } else {
        void open(() => summonTurn(conversation, prompt, opening?.files, openingBooking(conversation), opening?.caret));
    }
    return conversation.conversationId;
};

// A Fix with agent press (agentFix.ts): the brief, on the run the button stands at, in the tree the fix belongs to.
// One agent per failure, on the plan every surface with a Fix press reads (fix-attempt-plan.ts): one still in play is
// opened, one that ended with the failure standing carries on in its own conversation, and only a failure nobody is on
// opens a new one. Two agents on one failure of the owner's own checkout would undo each other there.
export const startFix = (fix: AgentFix, run?: AgentRunChoice): string => {
    const known = [...registry.value, ...archived.value].map((agent) => agent.id);
    const plan = planFixAttempt(fixBase(fix), registry.value, known);
    const { conversationId } = plan;
    // A press the daemon has not carded yet has its chat open already.
    const pressed = plan.kind === `new` && openConversation(conversationId) !== undefined;
    if (plan.kind === `new` && !pressed) {
        return startAgent(fixPrompt(fix), undefined, run, { shared: fix.tree === `shared`, id: conversationId });
    }
    openById(conversationId);
    const conversation = plan.kind === `busy` || pressed ? undefined : openConversation(conversationId);
    if (conversation !== undefined) {
        if (run !== undefined) {
            wearRunChoice(conversation, run);
        }
        summonTurn(conversation, plan.kind === `resend` ? fixPrompt(fix) : fixNudge(fix), undefined, openingBooking(conversation));
    }
    revealConversation(plan);
    return conversationId;
};

// Same press as startAgent but without the send: a suggestion the user hasn't read isn't a task they asked for, so the
// text stays in the composer, editable. It never goes over words of the reader's (composingConversation).
export const composeAgent = (prompt: string): void => {
    const conversation = composingConversation();
    offerWords(conversation, prompt);
    showComposer(conversation);
};

/**
 * The unsent draft about one thing on screen (a contact's message), in the conversation whose id says which, opening on
 * `words`. Pressed again, what already stands under that id is shown as it is: the draft with whatever the reader made of
 * it, or the agent on it.
 */
export const composeAbout = (id: string, words: string): void => {
    const card = useAgents().agentById(id);
    if (card !== undefined && card.status !== `draft`) {
        showById(id);
        return;
    }
    const open = openConversation(id);
    if (open === undefined && card !== undefined) {
        // Closed with its words still waiting: opened from its card, which knows who they are for as well.
        summonChat({ kind: `reveal`, verb: `show`, entries: [agentTabOf(agentSeed(card))], focus: id, caret: true });
        revealConversation({ conversationId: id });
        return;
    }
    const conversation = open ?? draftConversation(id);
    if (!conversation.unsent.value) {
        conversation.draft.value = words;
    }
    showComposer(conversation);
};

/** This chat in every window with the caret in its composer, and no page turned to for it. */
export const summonComposer = (conversation: Conversation): void =>
    summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: true });

/** Shows this chat in every window with the caret in its composer: the draft waits there for the reader's Send. */
export const showComposer = (conversation: Conversation): void => {
    summonComposer(conversation);
    revealConversation(conversation);
};

// Work an agent left off its own branch (a copy on another branch, or on none) never lands. The ask goes into that
// agent's composer rather than straight to it: a turn may be running, and the reader decides when it goes.
export interface StrayCopy {
    readonly repo: string;
    readonly branch?: string | undefined;
    readonly uncommitted?: boolean | undefined;
}
const strayPrompt = (strays: readonly StrayCopy[]): string =>
    [
        `Some of your work is not on your own branch, so landing leaves it out:`,
        ...strays.map(
            (stray) =>
                `- \`${stray.repo}\`: ${stray.branch === undefined ? `on no branch (detached HEAD)` : `on branch \`${stray.branch}\``}${stray.uncommitted === true ? `, with uncommitted changes` : ``}`,
        ),
        `Commit anything uncommitted there, then bring those commits onto the branch of your own worktree, so the next land carries them.`,
    ].join(`\n`);
export const draftStrayAsk = (id: string, strays: readonly StrayCopy[]): void => {
    const conversation = openConversation(id);
    if (conversation === undefined) {
        return;
    }
    offerWords(conversation, strayPrompt(strays));
    showComposer(conversation);
};

/** The open conversation with this id, or none. */
export const openConversation = (id: string): Conversation | undefined =>
    useChat().conversations.value.find((candidate) => candidate.conversationId === id);

// Land: carries the agent's worktree branches into main; a conflict refuses every write. `span: cumulative` re-reads
// from the branch's base for work already landed then discarded; `force` overrides the turn guard and must come only
// from a press that showed the warning first.
// No headers deadline: the answer comes once the work is in the tree, and a large delta takes longer than the bound;
// the card's `landing` status, drawn from the press on, carries the wait. `measure` moves no card: it only re-judges.
// Every press goes through here and no automatic land does (those are the daemon's, at a turn's end), so this is also
// where a pressed land lets its chat go (releasesChat).
export const landAgent = async (
    id: string,
    mode: LandMode = `check`,
    span: AgentSpan = `outstanding`,
    force = false,
    at: AgentReach = undefined,
): Promise<LandResult> => {
    const body: Parameters<typeof sandboxRpc.agents.land>[0] = { id, mode, span, force };
    // A reader in plain words gets the documents the conversation made with its Accept even where git ignores them
    // (the daemon's produced-files.ts); a developer's land stays exactly what git says it is.
    if (useAudience().maker.value) {
        body.includeDocuments = true;
    }
    const request = (): Promise<LandResult> => sandboxRpc.agents.land(body, { context: { at, deadline: false } });
    if (mode === `measure`) {
        return request();
    }
    // Read before the press: the claim draws the card `landing` from here on, which reads as a turn in flight.
    const card = cardAt(id, at);
    const result = await underClaim(id, at, `land`, request, (answer) => answer.landed);
    if (releasesChat(mode, result, card)) {
        summonChat({ kind: `release`, conversationIds: [id], ...(at === undefined ? {} : { box: at }) });
    }
    return result;
};

// Whether a land pressed by hand lets its chat go: accepting the work is as plain a "done with this" as archiving it,
// but a landed card stays in Finished, so the chat is released (summons `release`) rather than retired. Only a `check`
// land that carried work, from a card with nothing live in it:
// - `merge` leaves conflict markers in the tree, work the reader may still want the agent for
// - a land that moved nothing settled nothing (nothingLanded says so), and one refused settled less
// - a forced land into a running turn, or a land beside a question, leaves the conversation mid-work
// - a card this browser can't see is one it can't vouch for
const releasesChat = (mode: LandMode, result: LandResult, card: AgentStanding | undefined): boolean =>
    mode === `check` && result.landed && result.changed && card !== undefined && !turnInFlight(card) && !awaitingUser(card);

// What a land that moved nothing says, wherever it was pressed. Landed-with-nothing-to-show is the one outcome neither
// the board nor the review can see for itself — both list what the BRANCH holds — so saying nothing left a press that
// did nothing looking exactly like one that worked.
export const nothingLanded = (): string => useVocabulary().value.nothingToLand;

// A collaborator's stand-in for a land they can't perform (the daemon floors `land` at maintainer): stamps the ask so
// every maintainer's board wears it.
export const requestLandAgent = (id: string, at: AgentReach = undefined): Promise<AgentSummary> =>
    sandboxRpc.agents.requestLand({ id }, { context: { at } });

// Makes a member answerable for a conversation (claim, hand over, take over: one route, the daemon decides which the
// caller may). `to` is an address; the daemon checks it against the members it knows.
export const assignAgent = (id: string, to: string, at: AgentReach = undefined): Promise<AgentSummary> =>
    sandboxRpc.agents.assign({ id, to }, { context: { at } });

// Puts the caller's mark on a card, or takes it off; the daemon attributes it to the verified identity, so nothing here
// says who. `on` states which, rather than flipping what's stored, so a double press lands where one did.
export const reactToAgent = (id: string, emoji: string, on: boolean, at: AgentReach = undefined): Promise<AgentSummary> =>
    sandboxRpc.agents.react({ id, emoji, on }, { context: { at } });

// How much of a conversation reaches the caller's devices, tab and sounds (sandbox-contract schemas/agent-people.ts);
// the daemon keeps it as the verified caller's own, and `null` goes back to the default. The card comes back with it.
export const notifyFromAgent = (id: string, level: NotifyLevel | null, at: AgentReach = undefined): Promise<AgentSummary> =>
    sandboxRpc.agents.notify({ id, level }, { context: { at } });

// Rings the caller's devices for this conversation's next ending, once, however little they chose to hear (`on` states
// which, as for a mark). The daemon takes it off as it tells them.
export const tellWhenDone = (id: string, on: boolean, at: AgentReach = undefined): Promise<AgentSummary> =>
    sandboxRpc.agents.tellWhenDone({ id, on }, { context: { at } });

// The same press on a card no turn has started yet (a draft, an open new chat), which has no registry entry for `react`
// to mark: the sandbox keeps the caller's marks beside their draft until the first turn carries them onto the card.
// Answered with the marks it now carries; rejects, saying why, against a sandbox too old to keep them.
export const reactToDraft = (id: string, emoji: string, on: boolean, at: AgentReach = undefined): Promise<readonly AgentReaction[]> =>
    markDraft(id, emoji, on, at);

// Hands a land conflict back to the agent to resolve in its own worktree, rather than making the user merge by hand or
// discarding the work. An ordinary turn: it lands in the transcript, a running turn takes it as steering, and Stop
// works on it like any other.

// How the press ended, with the one sentence each outcome owes, so callers can't invent their own wording.
export type ResolveAsk =
    // The daemon took the turn.
    | { readonly kind: `sent` }
    // Nothing was left to resolve and the press put the card right: good news, told as a floating receipt.
    | { readonly kind: `settled`; readonly why: string }
    // No turn could help, told on the caller's failure strip.
    | { readonly kind: `refused`; readonly why: string }
    // Opened but never taken (a Stop, a refusal at the door, a later press); whatever ended it has said so already.
    | { readonly kind: `dropped` };

// The card moves and the chat opens the turn on the press, and the report its words need is read meanwhile, not first.
// Resolves once the daemon took the turn or it went nowhere, never at its end, which would hold a busy flag for minutes.
// `prompt`: a turn the caller already composed (keepDeletedPrompt), sent as this same errand without reading the report.
export const askAgentToResolve = async (id: string, prompt?: string): Promise<ResolveAsk> => {
    const { agentById, open } = useAgents();
    const agent = agentById(id);
    if (agent !== undefined) {
        open(agent);
    }
    const conversation = openConversation(id);
    // Send only to conversations that still have an open agent card.
    if (conversation === undefined) {
        return { kind: `refused`, why: t(`agents.agentActions.noConversationLeft`) };
    }
    const press = claim(id, undefined, `turn`);
    const read = new AbortController();
    // The verdict alone, not the whole review: the review's per-file line counts cost tens of seconds on a large
    // branch, and the turn waited on them before anything reached the daemon or any other window watching this chat.
    const report = prompt === undefined ? sandboxRpc.agents.conflicts({ id }, { signal: read.signal }) : Promise.resolve({ conflicts: undefined });
    // Awaited only inside `compose`, which a superseded press never reaches; its rejection is still thrown there.
    report.catch(() => undefined);
    // Settled by `compose` itself whenever it answers without a prompt; a turn that never went says nothing.
    let unsent: ResolveAsk = { kind: `dropped` };
    let taken = false;
    try {
        await transcriptShown(conversation);
        // A press made on this card while its chat was painting (a Stop, a discard) is the one that counts.
        if (!press.stands()) {
            read.abort();
            return unsent;
        }
        // The app composed this turn, so it runs as the agent, not on whatever the composer in THIS window happens to
        // hold: a tab minted from a history row or a second window carries the last pick made there, and a turn sent on
        // it both spends against a model the user never chose for this agent, relabels the card with it afterwards, and
        // bills an account this conversation was not running on.
        wearAgentRun(conversation, agent);
        taken = await conversation.turn.startErrand(errands().landConflict.opening, async (signal) => {
            signal.addEventListener(`abort`, () => read.abort());
            if (prompt !== undefined) {
                return prompt;
            }
            const { conflicts } = await report;
            const answer = await answerFor(id, conflicts);
            if (typeof answer === `string`) {
                return answer;
            }
            unsent = answer;
            return undefined;
        });
    } finally {
        press.settle(taken);
    }
    return taken ? { kind: `sent` } : unsent;
};

// What a freshly read report asks of the press: the prompt to send, or the reason there is none.
const answerFor = async (id: string, conflicts: AgentChanges[`conflicts`]): Promise<string | ResolveAsk> => {
    // Nothing at all in a report re-derived at read time means the stored refusal has since lost its premise, and the
    // card is sitting in Attention over a clash that no longer exists. That is a repair, not a refusal: see `rejudged`.
    if (conflicts === undefined || conflicts.length === 0) {
        return rejudged(id);
    }
    // Refusing is not a send: the user's own uncommitted edits are the one thing a rebase can't reach, so they're named
    // explicitly rather than sent to the agent as a task.
    const blockers = blockersOf(conflicts);
    if (agentBlockers(blockers).length > 0) {
        return resolvePrompt(conflicts);
    }
    const yours = userBlockers(blockers).length;
    return {
        kind: `refused`,
        why:
            yours > 0
                ? t(`agents.agentActions.rebaseCantReach`, { count: yours }, yours)
                : // A refusal naming no path at all is a repo the land couldn't reach (land.ts). Naming it beats sending
                  // the reader to a report whose entire content is this one sentence.
                  t(`agents.agentActions.landCouldntReach`, { repos: conflicts.map((conflict) => conflict.repo).join(`, `) }),
    };
};

// The report has evaporated: every blocker the stored refusal named applies cleanly today. That refusal is what holds
// the card in Attention, and only a land may retire it (agents-registry.recordLanded), so this runs the one land mode
// that judges without writing: `measure` touches no main tree, and re-judges precisely because a refusal is stored.
// Repairing beats reporting — the alternative was a sentence sending the reader to a report with nothing in it.
const rejudged = async (id: string): Promise<ResolveAsk> => {
    try {
        await landAgent(id, `measure`);
        await invalidateAgentAction(id);
        return { kind: `settled`, why: t(`agents.agentActions.readyToLand`) };
    } catch {
        // The re-check itself failed (a land holding the repo, a daemon that went away); the card stays as it was.
        return { kind: `refused`, why: t(`agents.agentActions.recheckFailed`) };
    }
};

// What the agent's next turn is picked to run on, else its last run (useAgents-fleet.ts onNextPick), with the account that
// pays for it. Absent for an agent that has never run one, leaving the tab's picks alone.
const wearAgentRun = (conversation: Conversation, agent: FleetAgent | undefined): void => {
    if (agent === undefined) {
        return;
    }
    if (agent.model !== undefined && agent.model !== ``) {
        conversation.selection.apply({
            kind: `wearModel`,
            pin: {
                provider: agent.provider,
                model: agent.model,
                harness: agent.harness,
                ...(agent.effort !== undefined ? { effort: agent.effort } : {}),
                ...(agent.thinking !== undefined ? { thinking: agent.thinking } : {}),
            },
        });
    }
    // After wearModel, never before: pointing at a provider re-scopes the account to that provider's remembered one.
    // Unnamed, the account is the daemon's to pick by headroom, and an account sitting idle BECAUSE it refuses reads
    // there as the emptiest — so the errand hops off the account the work ran on, retiring its session with it.
    if (agent.account !== undefined && agent.account !== ``) {
        conversation.selection.apply({ kind: `set`, picks: { account: agent.account } });
    }
};

// A run button's choice, worn as the card's rather than the reader's (wearModel): nothing is remembered for the next new
// chat, and the composer's own pick is left as it was. Speed rides along since wearModel leaves it, and a fresh draft's
// is off; the account after wearModel, which re-scopes it to the provider it points at.
const wearRunChoice = (conversation: Conversation, run: AgentRunChoice): void => {
    conversation.selection.apply({
        kind: `wearModel`,
        pin: {
            provider: run.provider as AgentProvider,
            model: run.model,
            ...(run.harness !== undefined ? { harness: run.harness as AgentHarness } : {}),
            ...(run.effort !== undefined ? { effort: run.effort } : {}),
            ...(run.thinking !== undefined ? { thinking: run.thinking } : {}),
        },
    });
    conversation.selection.apply({ kind: `set`, picks: { fast: run.fast === true, ...(run.account !== undefined ? { account: run.account } : {}) } });
};

// Discard: drop the worktrees, the agent/<id> branches, and the registry entry. Irreversible; the card leaves on the
// press and comes back only if the daemon refuses.
export const discardAgent = (id: string, at: AgentReach = undefined): Promise<void> =>
    underClaim(id, at, `discard`, async () => {
        await sandboxRpc.agents.discard({ id }, { context: { at } });
    });

// Work somebody brought in by hand after a refused land (a patch applied, a merge resolved elsewhere): the sandbox
// records it as landed where it was headed and clears the report, writing nothing (its land-by-hand.ts settleByHand), so the card
// files as landed. The one way out for work adapted on its way in, which the sandbox cannot recognise by its content.
export const settleAgent = (id: string, at: AgentReach = undefined): Promise<AgentSummary> => sandboxRpc.agents.settle({ id }, { context: { at } });

// Takes landed updates back out of the workspace (undoLanded.ts), named by the keys they were listed under. No headers
// deadline, as a land has none: the answer comes once the files are back.
export const undoLandedUpdates = (id: string, updates: readonly string[], at: AgentReach = undefined): Promise<AgentUndoResult> =>
    sandboxRpc.agents.undo({ id, updates: [...updates] }, { context: { at, deadline: false } });

// A conversation latched to a runner, brought to this sandbox with its work: the runner sends what it holds, and the next
// message runs here in the same checkout (the sandbox's runners/move-here.ts). Refused, with the reason, while that
// would leave work behind.
export const moveAgentHere = (id: string, at: AgentReach = undefined): Promise<AgentSummary> => sandboxRpc.agents.moveHere({ id }, { context: { at } });

// Scratch is what a land leaves in the conversation's copy (AgentChanges.scratch). Including stages it there, so the
// next land carries it; deleting removes it from the copy. Both name paths exactly as the review listed them.
export const includeAgentScratch = async (id: string, repo: string, paths: readonly string[], at: AgentReach = undefined): Promise<void> => {
    await sandboxRpc.agents.includeScratch({ id, repo, paths: [...paths] }, { context: { at } });
};

export const deleteAgentScratch = async (id: string, repo: string, paths: readonly string[], at: AgentReach = undefined): Promise<void> => {
    await sandboxRpc.agents.deleteScratch({ id, repo, paths: [...paths] }, { context: { at } });
};

// Ignored outputs are what the conversation wrote that the repository's ignore rules exclude (AgentChanges.ignored).
// Copying puts each at the same path in the main tree, beside git rather than through it; named as the review listed.
export const copyAgentIgnored = async (id: string, repo: string, paths: readonly string[], at: AgentReach = undefined): Promise<void> => {
    await sandboxRpc.agents.copyIgnored({ id, repo, paths: [...paths] }, { context: { at } });
};

// A clone of its own a turn left in its copy (AgentSummary.reach.stranded): folded into the repository around it, or made
// a workspace repository. `dropCommits` is the count the press showed, the daemon's proof the reader saw what folding drops.
export const settleAgentClone = async (id: string, dir: string, action: `fold` | `adopt`, dropCommits?: number): Promise<void> => {
    // Zero commits is nothing to drop: the daemon is asked plainly.
    await sandboxRpc.agents.settleClone({ id, dir, action, dropCommits: dropCommits === 0 ? undefined : dropCommits });
};

// The card a press acts on, from whichever roster it came from.
const cardAt = (id: string, at: AgentReach): (AgentStanding & { readonly run?: string }) | undefined =>
    at === undefined ? useAgents().agentById(id) : otherBoxes.value.find((box) => box.sandbox.id === at)?.agents.find((agent) => agent.id === id);

// The run a card shows under way; undefined for a turn with none to name.
const shownRun = (id: string, at: AgentReach): string | undefined => cardAt(id, at)?.run;

// True cancel for an in-flight turn, the card reading `stopping` from the press. A conversation streaming in a tab here
// is stopped by that tab (TurnClient.stop), which is what every Stop in a chat does too: its ending reaches the card
// through the strip (TabFacts.ending), so the board and the chat are drawn from one press whichever was pressed. The tab
// is matched on (id, box), since an id repeats across boxes. Otherwise the daemon is told, under a claim: the press names
// the run its card shows, so it cannot cancel a turn that started after it; `live` is for a caller setting the
// conversation aside whichever turn it is on. A Stop pressed on a sandbox that is away is asked once it answers, and of that
// sandbox, whichever one the browser points at by then.
export const stopAgent = (id: string, at: AgentReach = undefined, options: { readonly live?: true } = {}): Promise<void> => {
    const tab = useChat().conversations.value.find((candidate) => candidate.conversationId === id && candidate.box.value === at);
    if (tab !== undefined && tab.turn.streaming.value && options.live === undefined) {
        tab.turn.stop();
        return Promise.resolve();
    }
    return underClaim(id, at, `stop`, async () => {
        if (options.live === true) {
            await sandboxRpc.agent.stop({ conversationId: id, live: true }, { context: { at } });
            return;
        }
        const run = shownRun(id, at);
        const box = aimedFromHere(at);
        if (awayAt(at)) {
            await whenAnswering(box);
        }
        await sandboxRpc.agent.stop(run === undefined ? { conversationId: id, live: true } : { conversationId: id, run }, { context: { at: box() } });
    });
};

// After a land or discard, invalidate the agent's review plus the workspace-wide changes and snapshot history so every
// surface converges. The two workspace reads go by prefix, every box's, since a land in another box changes that box's
// own `/work`.
export const invalidateAgentAction = async (id: string, at: AgentReach = undefined): Promise<void> => {
    if (at !== undefined) {
        refreshAcross();
    }
    await Promise.all(
        [...agentReviewKeys(id, at), ...workingReviewKeys, rpcPrefix(`history.list`)].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
};
