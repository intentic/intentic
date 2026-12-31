import { empty, restates } from "./fold/transcript-bubbles.js";
import { interruptAssistant } from "./transcript-interruption.js";
import { settledRequests } from "../policy/request-status.js";
import type { AgentEvent } from "../events/agent-events.js";
import { type CardPlace, cardOf, ended, ownFields, resultWords } from "./transcript-cards.js";
import { drawInline, type InlineEvent, supersedeEarlier } from "./transcript-inline.js";
import {
    REQUEST_FIELDS,
    type TranscriptRequests,
    type TranscriptPatch,
    type TranscriptRow,
    type TranscriptSubagent,
    type TranscriptTool,
} from "../events/transcript.js";
import { keptWarmLine, keptWarmNotice } from "../schemas/keep-warm.js";
import { freshStartToNote, isStartingFrame, startingRow } from "./notice-rows.js";
import { isLandConflict } from "../events/land-conflict.js";
import { turnedAwayCode } from "../policy/failure-codes.js";
import { errorRow, RENEWAL_WITHDRAWN, RENEWING } from "../events/failure-rows.js";
import { mentionedPathTokens } from "./mentions.js";
import { unspokenPromptRow } from "../events/agent-words.js";
import { takeToolUpdate } from "../events/tool-update.js";
import { needRowText } from "../events/need-wake.js";
import { noticeCode, sandboxNoticeOf } from "../events/sandbox-notice.js";
import { installRow, landedRow, type SyncFacts, syncLine } from "./land-rows.js";

// Folds a turn's frames into rows once, live and for the settled record alike, so a reopened chat matches what was on
// screen. The main turn's frames are its rows; a frame a subagent produced (tagged with the call that spawned it) nests
// under that call's card. Rows mutate in place; every patch carries a copy of what it names.
//
// Every subagent lands on the card of the call that started it, whichever mechanism started it. An in-process one (the
// runtime's own Agent/Task tool) is named by that call's id, so its card is found at once. A spawned one is named by its
// own conversation id, and every door that spawns one answers with that id (the spawn tool's `child`, the `agents
// spawn` CLI's first line), so its frames wait until a card's result names it, then ride that card from there on.
//
// A message said into the turn while the model is mid-sentence stands under that sentence, never through it: a runtime
// hands it to the model between requests, so the block being written was written without it and is finished in its own
// row, above. What the turn does next is drawn beneath the message (2026-12-23: replies were cut mid-word, and the rest
// of the sentence read as the answer to words the model had not seen).

// `unsent`: called back before its request left for a provider, so nothing of it happened (finish).
export type TurnEnding = "settled" | "stopped" | "unsent";

// A compaction's row, live and restored from the provider's store alike.
export const COMPACTED_NOTICE = "Context compacted to free up space.";
export const compactedRow = (): TranscriptRow => ({ role: "notice", text: COMPACTED_NOTICE, noticeCode: noticeCode({ code: "compacted" }) });

// Strips undefined fields, so spreading a partial frame never overwrites a field an earlier frame already set.
const defined = <T extends object>(value: T): Partial<T> =>
    Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as Partial<T>;

// The turn's opening user row: text, timestamp, attachments, the message's id, and whatever the daemon later stamps onto
// it (checkpoint, notes).
export const userRow = (text: string, sentAt: number, attachments: readonly string[], messageId?: string): TranscriptRow => {
    // Drops an attachment already inline as an @-mention, unless it's a generated upload path (its own thumbnail).
    const inline = new Set(mentionedPathTokens(text));
    const chips = attachments.filter((path) => !inline.has(path) || path.includes(`/records/artifacts/attachments/`));
    return { role: "user", text, sentAt, ...(chips.length > 0 ? { attachments: chips } : {}), ...(messageId === undefined ? {} : { messageId }) };
};

// These carry facts about the turn, not rows in it; the run relays them as themselves.
const TURN_FACT_KINDS = [
    "session", "init", "sent", "unsent", "terminal", "browser", "commands", "rate_limit_info", "fast_mode", "provider_retry", "allowance_usage",
    "account_usage", "context_usage", "mode", "agent_status", "page_draft", "file_draft", "spend", "done",
] as const satisfies readonly AgentEvent["kind"][];
const TURN_FACTS: ReadonlySet<string> = new Set(TURN_FACT_KINDS);
type TurnFact = Extract<AgentEvent, { kind: (typeof TURN_FACT_KINDS)[number] }>;
const isTurnFact = (event: AgentEvent): event is TurnFact => TURN_FACTS.has(event.kind);

/**
 * What a fold knows of its turn beside the rows themselves. Kept with the rows as they stood at one moment, it lets another
 * fold go on from there as this one would have (the `resumed` a fold is made with): a daemon taking over a turn whose
 * agent outlived the daemon before it.
 */
export interface FoldStanding {
    readonly bubble?: number | undefined;
    readonly writing: boolean;
    readonly steerRows: number[];
    readonly steeredRows: number[];
    readonly unplaced: [string, TranscriptSubagent][];
}

export class TranscriptFold {
    readonly rows: TranscriptRow[] = [];
    // Row index of each user steer, in order; the daemon anchors rewind state to these once the turn settles.
    readonly steerRows: number[] = [];
    // Row index of everything steered in, whoever spoke: a retract takes these back with the opening they followed.
    private steeredRows: number[] = [];
    // Index of the open assistant bubble: the last row, since every other row kind closes it first, except a message that
    // arrived while its prose was being written (`writing`), which stands beneath it.
    private bubble: number | undefined;
    // Whether the open bubble's prose or thinking is mid-block, so its next words go on there whatever stands under it.
    private writing = false;
    private readonly cards = new Map<string, CardPlace>();
    // A subagent's own id to the card of the call that started it, once that card is known.
    private readonly placed = new Map<string, string>();
    // A subagent heard before its card: born, and perhaps already moving, while the call that started it had not yet
    // said its id. Placed as soon as a card claims it; dropped with the fold if none ever does.
    private readonly unplaced = new Map<string, TranscriptSubagent>();
    // requestId to the row holding its card, for frames landing on it later (a reply, a late sentence, a receipt).
    private readonly parked = new Map<string, number>();
    // The turn's opening user row, where the checkpoint and daemon notes land; cleared once `retract` takes it back.
    private opener: number | undefined;
    // Set by `retract` and by an `unsent` finish: this turn never ran, and its message went back to the conversation's queue.
    private unrun = false;
    // Set by a refusal at the door, whoever keeps the words: nothing said into the turn from then on can reach a model.
    private refused = false;

    // `now`, when given, stamps each card's start and end and each assistant or notice row's opening as the frame that
    // brings it is folded: a runtime's frames carry no clock, so the live fold is the one place these moments are known.
    // A fold replaying frames after the fact is given none, since its own clock would date them all to the replay.
    // `resumed`: `opening` is a turn part way through, and this is what the fold that drew it knew.
    constructor(
        opening: readonly TranscriptRow[],
        private readonly now?: () => number,
        resumed?: FoldStanding,
    ) {
        for (const [index, row] of opening.entries()) {
            this.rows.push(row);
            // A run carried on after a restart opens on the cards it had raised, which it raises again: each is found
            // where it stands, so the frame that re-raises it, and the one that settles it, land on that row.
            for (const field of REQUEST_FIELDS) {
                const requestId = row[field]?.requestId;
                if (requestId !== undefined) {
                    this.parked.set(requestId, index);
                }
            }
        }
        const opener = this.rows.findIndex((row) => row.role === "user");
        this.opener = opener === -1 ? undefined : opener;
        if (resumed !== undefined) {
            this.goOnFrom(resumed);
        }
    }

    private goOnFrom(resumed: FoldStanding): void {
        this.bubble = resumed.bubble !== undefined && this.rows[resumed.bubble]?.role === "assistant" ? resumed.bubble : undefined;
        this.writing = resumed.writing && this.bubble !== undefined;
        this.steerRows.push(...resumed.steerRows);
        this.steeredRows = [...resumed.steeredRows];
        for (const [id, subagent] of resumed.unplaced) {
            this.unplaced.set(id, subagent);
        }
        for (const [index, row] of this.rows.entries()) {
            this.placeCards(row.tools ?? [], index);
        }
    }

    // The cards already drawn, each found again by its call's id and by the subagent it carries.
    private placeCards(tools: readonly TranscriptTool[], row: number, parent?: string): void {
        for (const tool of tools) {
            this.cards.set(tool.id, { tool, row, ...(parent === undefined ? {} : { parent }) });
            if (tool.subagent !== undefined) {
                this.placed.set(tool.subagent.id ?? tool.id, tool.id);
            }
            this.placeCards(tool.children ?? [], row, tool.id);
        }
    }

    /** What this fold knows beside its rows, as of now (FoldStanding). */
    get standing(): FoldStanding {
        return {
            bubble: this.bubble,
            writing: this.writing,
            steerRows: [...this.steerRows],
            steeredRows: [...this.steeredRows],
            unplaced: structuredClone([...this.unplaced]),
        };
    }

    /**
     * Hears again a frame its rows already hold, drawing nothing: a run's log keeps a card still running without what it
     * shows (sessions/run-log.ts), which only the frame can put back.
     */
    recall(event: AgentEvent): void {
        if ((event.kind !== "tool_call" && event.kind !== "tool_call_update") || event.content === undefined) {
            return;
        }
        const tool = this.cards.get(event.id)?.tool;
        if (tool !== undefined && !ended(tool.status)) {
            tool.content = event.content;
        }
    }

    /** Folds one frame in; returns the patches it produced, in order. */
    apply(event: AgentEvent): TranscriptPatch[] {
        const parent = "parentToolUseId" in event ? event.parentToolUseId : undefined;
        if (parent !== undefined) {
            return this.applyChild(event, parent);
        }
        // What the turn started from, each a row of its own rather than a stamp on the message: what was left out is not
        // part of what was sent, and the fold beside the message only ever lists notes that actually rode.
        if (isStartingFrame(event)) {
            return this.pushRow(startingRow(event));
        }
        if (isTurnFact(event)) {
            return [];
        }
        switch (event.kind) {
            case "delta": {
                if (event.text.length === 0) {
                    return [];
                }
                const [index, opened] = this.openProse();
                const at = this.says(index, opened);
                this.rows[index]!.text += event.text;
                return [...opened, { op: "text", index, text: event.text, ...(at === undefined ? {} : { at }) }];
            }
            case "thinking": {
                if (event.text.length === 0) {
                    return [];
                }
                const [index, opened] = this.openProse();
                const row = this.rows[index]!;
                row.thinking = `${row.thinking ?? ""}${event.text}`;
                return [...opened, { op: "thinking", index, text: event.text }];
            }
            case "text_end":
                return this.endBlock();
            case "unsaid":
                return this.unsay(event);
            case "tool_call": {
                const [index, opened] = this.open();
                const tool = cardOf(event, this.now?.());
                const row = this.rows[index]!;
                (row.tools ??= []).push(tool);
                this.cards.set(tool.id, { tool, row: index });
                this.claimById(tool);
                return [...opened, { op: "tool", index, tool: structuredClone(tool) }];
            }
            case "tool_call_update":
                // Present fields replace the prior value (snapshot semantics); an unmatched update drops.
                return this.patchCard(event.id, (tool) => {
                    if (event.status !== undefined) {
                        tool.status = event.status;
                        // The first final status is when the result arrived; a later frame re-sending it is not.
                        if (ended(event.status) && tool.endedAt === undefined && this.now !== undefined) {
                            tool.endedAt = this.now();
                        }
                    }
                    takeToolUpdate(tool, event);
                    if (event.content !== undefined) {
                        tool.content = event.content;
                        this.claimByResult(tool);
                    }
                });
            case "subagent":
                return this.subagentBorn(event);
            case "subagent_update":
                return this.subagentMoved(event);
            case "todos": {
                const [index, opened] = this.open();
                this.says(index, opened);
                this.rows[index]!.todos = [...event.items];
                return [...opened, this.replace(index)];
            }
            case "usage": {
                // Lands on the last assistant bubble and closes it: a steered turn's stream can carry several turns.
                const {
                    kind: _kind,
                    account: _account,
                    cacheReadTokens: _read, cacheCreationTokens: _written,
                    openingCacheReadTokens: _openingRead, openingCacheCreationTokens: _openingWritten,
                    promptFingerprint: _fingerprint,
                    stream: _stream,
                    ...usage
                } = event;
                const index = this.rows.findLastIndex((row) => row.role === "assistant");
                const closed = this.closeBubble();
                if (index === -1) {
                    return closed;
                }
                this.rows[index]!.usage = usage;
                return [...closed, this.replace(index)];
            }
            case "steer":
                return this.steered(event);
            case "checkpoint":
                // Anchors the pre-turn snapshot id and this turn's transcript position on its user row, for rewind.
                return this.stampOpener((row) =>
                    Object.assign(row, { checkpointId: event.id }, event.index === undefined ? {} : { rewindIndex: event.index }),
                );
            case "preamble":
                // Collapses the daemon's preamble notes onto the row they went out with; an empty list is not a disclosure.
                return event.notes.length === 0 ? [] : this.stampOpener((row) => (row.notes = [...event.notes]), freshStartToNote(this.rows));
            case "prompt_cache": {
                // Only a conversation the sandbox kept warm gets a row: every other turn's cache is its own business.
                const line = keptWarmLine(event);
                const notice = keptWarmNotice(event);
                return line === undefined || notice === undefined ? [] : this.pushRow({ role: "notice", text: line, noticeCode: noticeCode(notice) });
            }
            case "worktree":
                return this.synced(event.sync, event.base);
            case "landed":
                return this.pushRow(landedRow(event));
            case "compact":
                return this.pushRow(compactedRow());
            case "install":
                return this.pushRow(installRow(event));
            case "agent_notice":
                // A runtime's own extension or loop said it: a notice row, so a reopened conversation still says it.
                return event.text.trim() === ""
                    ? []
                    : this.pushRow({
                          role: "notice",
                          text: event.text,
                          agentNotice: { level: event.level, ...defined({ source: event.source, sent: event.sent }) },
                      });
            case "error":
                // Keeps a refusal (no prose from the provider) from reading as a session that ended mid-question.
                // A refusal that ran nothing takes its message back out ahead of the notice standing in for it.
                return [...this.retract(event), ...this.withdrawRenewal(event), ...this.pushRow(errorRow(event, this.rows.some((row) => row.role === "assistant")))];
            case "plan": {
                // Folds a plan into an identical retired prose bubble instead of drawing the same markdown twice.
                const adjacent = this.rows.at(-1);
                // A plan raised again already has its row (park), and takes nobody's words a second time.
                const consumes = this.bubble === undefined && !this.parked.has(event.requestId) && restates(adjacent, event.text);
                if (consumes && adjacent !== undefined) {
                    adjacent.text = "";
                }
                return this.park(
                    event.requestId,
                    {
                        plan: {
                            requestId: event.requestId,
                            text: event.text,
                            status: "pending",
                            ...(event.document === undefined ? {} : { document: event.document }),
                        },
                    },
                    consumes ? this.rows.length - 1 : undefined,
                );
            }
            case "question":
                return this.park(event.requestId, {
                    question: {
                        requestId: event.requestId,
                        questions: event.questions,
                        status: "pending",
                        ...(event.document === undefined ? {} : { document: event.document }),
                    },
                });
            case "permission": {
                const { kind: _kind, answeredAlone: _alone, ...ask } = event;
                return this.park(event.requestId, { permission: { ...ask, status: "pending" } });
            }
            case "browser_help": {
                const { kind: _kind, ...ask } = event;
                return this.park(event.requestId, { browserHelp: { ...ask, status: "pending" } });
            }
            case "terminal_help": {
                const { kind: _kind, ...ask } = event;
                return this.park(event.requestId, { terminalHelp: { ...ask, status: "pending" } });
            }
            case "capability_offer":
                return this.park(event.requestId, { capabilityOffer: { requestId: event.requestId, offer: event.offer, status: "pending" } });
            case "payment_offer":
                return this.park(event.requestId, { paymentOffer: { requestId: event.requestId, offer: event.offer, status: "pending" } });
            case "card_offer":
                return this.park(event.requestId, { cardOffer: { requestId: event.requestId, offer: event.offer, status: "pending" } });
            case "credential_offer":
                return this.park(event.requestId, { credentialOffer: { requestId: event.requestId, offer: event.offer, status: "pending" } });
            case "page":
            case "review":
                return this.showInline(event);
            case "page_ask":
                return this.park(event.requestId, { pageAsk: { requestId: event.requestId, page: event.page, status: "pending" } });
            case "need":
                // A row of its own, not a park: the turn goes on, and the card reads the need's live state by its id.
                return this.pushRow({ role: "notice", text: needRowText(event.need), need: event.need });
            case "resolved":
                // Releases the card; the answering window already froze it locally, so this is a no-op there.
                return this.patchParked(event.requestId, (row) => Object.assign(row, settledRequests(row, event.reply)));
            case "capability_outcome":
                return this.patchParked(event.requestId, (row) => {
                    if (row.capabilityOffer !== undefined) {
                        row.capabilityOffer.outcome = { outcome: event.outcome, ...(event.id === undefined ? {} : { id: event.id }) };
                    }
                });
            case "payment_receipt":
                return this.patchParked(event.requestId, (row) => {
                    if (row.paymentOffer !== undefined) {
                        row.paymentOffer.receipt = {
                            outcome: event.outcome,
                            amountUsd: event.amountUsd,
                            ...(event.transaction === undefined ? {} : { transaction: event.transaction }),
                            ...(event.network === undefined ? {} : { network: event.network }),
                        };
                    }
                });
            case "card_receipt": {
                const { kind: _kind, requestId, ...receipt } = event;
                return this.patchParked(requestId, (row) => row.cardOffer !== undefined && Object.assign(row.cardOffer, { receipt }));
            }
            case "credential_receipt":
                return this.patchParked(event.requestId, (row) => {
                    if (row.credentialOffer !== undefined) {
                        row.credentialOffer.receipt = {
                            outcome: event.outcome,
                            ...(event.approvedBy === undefined ? {} : { approvedBy: event.approvedBy }),
                        };
                    }
                });
        }
    }

    /**
     * Drawn on the bubble whose call showed it (a page, a review's findings), which it then closes, as a card does: the
     * prose after it is the next row. A redraw of one already shown folds the earlier row to a line rather than drawing
     * two copies (transcript-inline.ts).
     */
    private showInline(event: InlineEvent): TranscriptPatch[] {
        const earlier = supersedeEarlier(this.rows, event);
        const [index, opened] = this.open();
        this.says(index, opened);
        drawInline(this.rows[index]!, event);
        this.bubble = undefined;
        return [...(earlier === undefined ? [] : [this.replace(earlier)]), ...opened, this.replace(index)];
    }

    /** A message pushed into a running turn; only a person's own message is a rewind anchor. */
    private steered(event: Extract<AgentEvent, { kind: "steer" }>): TranscriptPatch[] {
        // Said while a refused turn unwinds: the queue takes these words too, and draws them (handsBack).
        if (this.ranNothing || (this.handsBack && event.voice === undefined)) {
            return [];
        }
        const patches = this.drawSteer(event);
        this.steeredRows.push(this.rows.length - 1);
        return patches;
    }

    private drawSteer(event: Extract<AgentEvent, { kind: "steer" }>): TranscriptPatch[] {
        const unspoken = unspokenPromptRow(event.text);
        if (unspoken !== undefined) {
            return this.pushSteer(unspoken);
        }
        const row: TranscriptRow = { role: "user", text: event.text, sentAt: event.sentAt };
        for (const key of ["attachments", "editorContext", "messageId", "errand"] as const) {
            if (event[key] !== undefined) {
                Object.assign(row, { [key]: structuredClone(event[key]) });
            }
        }
        // The sandbox's own words say so on the row, so a reader never shows them as the owner's; an agent's words
        // come as their own card (agentWords), which names the agent.
        if (event.voice === "sandbox") {
            row.speaker = { kind: "sandbox" };
        }
        const patches = this.pushSteer(row);
        // Anchors pair by position with the checkpoints only a person's steer reserves.
        if (event.voice === undefined) {
            this.steerRows.push(this.rows.length - 1);
        }
        return patches;
    }

    /** Appends a daemon-authored row (a decision notice, card feedback) after everything said so far. */
    note(row: TranscriptRow): TranscriptPatch[] {
        return this.pushRow(row);
    }

    /**
     * Whether the turn ran nothing: refused before the model saw it, or called back unsent; never recorded (turn-runs).
     * Re-derived rather than latched, so a stream that spoke after its refusal still keeps what it said.
     */
    get ranNothing(): boolean {
        return this.unrun && !this.rows.some((row) => row.role === "assistant");
    }

    /**
     * Whether this frame turns the whole turn away at the door: a refusal before the model said a word. Asked before the
     * frame is applied, by whoever keeps the words. Whether anybody watches is not asked (2026-12-25): a run nobody
     * watches is the one whose words no composer holds, and answering false for it lost two approved actions turned away
     * for memory, with nothing left to send them again. Nor is whether anything was said into it meanwhile (2026-12-26,
     * tide-hs4z): a turn took a minute and a half to reach the door on a machine short of memory, a second message sent
     * then was said into it, and answering false for that called the turn one that ran, so both messages were recorded as
     * sent under "Message held" with nothing holding them.
     */
    turnedAway(event: AgentEvent): boolean {
        return event.kind === "error" && turnedAwayCode(event.code) && !this.rows.some((row) => row.role === "assistant");
    }

    /**
     * Whether what a person said into the turn goes back to the conversation's queue: a refusal at the door means no model
     * read it. True whoever keeps the opening, since whoever does took what was said in with it (turn-runs.ts) or, for a
     * run nobody watches and nothing keeps, left it.
     */
    get handsBack(): boolean {
        return this.refused && !this.rows.some((row) => row.role === "assistant");
    }

    // The queue holds these words for another press, so a bubble left standing repeats them once per press. Splicing is
    // safe because nothing ran: no open bubble, no parked card. A turn the sandbox kept (`held`) keeps every message and is
    // recorded, no queue holding a copy; one nobody watches keeps its own, and gives back what a person said into it.
    private retract(event: Extract<AgentEvent, { kind: "error" }>): TranscriptPatch[] {
        if (!this.turnedAway(event)) {
            return [];
        }
        this.refused = true;
        if (event.held !== undefined) {
            return [];
        }
        if (event.unattended === true) {
            return this.takeBack(this.steerRows);
        }
        this.unrun = true;
        // An opening the daemon wrote (a watch wake, a resume disclosure) has no bubble to take back, and is still unrun.
        return this.takeBack([...(this.opener === undefined ? [] : [this.opener]), ...this.steeredRows]);
    }

    // Takes these rows out, the last first so each index still names its row, and with them every note of where they stood.
    private takeBack(rows: readonly number[]): TranscriptPatch[] {
        const gone = rows.toSorted((a, b) => b - a);
        for (const index of gone) {
            this.rows.splice(index, 1);
        }
        // An opening left standing is above everything said into the turn, so its own index holds.
        this.opener = this.opener === undefined || gone.includes(this.opener) ? undefined : this.opener;
        this.steeredRows = [];
        this.steerRows.length = 0;
        return gone.map((index) => ({ op: "drop", index }));
    }

    // A run holds one hold, and each failure replaces it: a later failure in the run that armed a credential renewal is
    // what the sandbox acts on now, so the renewal row's "continues automatically" is no longer true. It says the turn
    // stopped instead, and no longer names a wait nobody is running. A renewal armed again keeps its promise.
    private withdrawRenewal(event: Extract<AgentEvent, { kind: "error" }>): TranscriptPatch[] {
        if (event.code === "claude-token-refused" && event.autoResume === "scheduled") {
            return [];
        }
        const index = this.rows.findLastIndex((row) => row.role === "notice" && row.noticeWait === "credentialRenewal");
        const row = this.rows[index];
        if (row === undefined) {
            return [];
        }
        const { noticeWait: _withdrawn, ...rest } = row;
        const withdrawn: TranscriptRow = { ...rest, text: row.text.replace(RENEWING, RENEWAL_WITHDRAWN) };
        // The code says the same as the words: the row still quotes its failure, and now reports the stop.
        const renewing = sandboxNoticeOf(row);
        if (renewing?.code === "renewing") {
            withdrawn.noticeCode = noticeCode({ code: "renewalWithdrawn", params: renewing.params });
        }
        this.rows[index] = withdrawn;
        return [this.replace(index)];
    }

    /**
     * Ends the turn: closes the open bubble, freezes every still-pending card as nobody's decision, and notes a user
     * stop. One called back unsent takes every row it drew with it: the conversation's queue holds its words again.
     */
    finish(ending: TurnEnding): TranscriptPatch[] {
        if (ending === "unsent") {
            return this.callBack();
        }
        const patches = this.closeBubble();
        for (const [index, row] of this.rows.entries()) {
            if (interruptAssistant(row, this.now?.())) {
                patches.push(this.replace(index));
            }
        }
        if (ending === "stopped") {
            patches.push(...this.pushRow({ role: "notice", text: `Stopped.`, noticeCode: noticeCode({ code: "stopped" }) }));
        }
        return patches;
    }

    private callBack(): TranscriptPatch[] {
        const patches = this.rows.map((_row, index): TranscriptPatch => ({ op: "drop", index })).toReversed();
        this.rows.length = 0;
        this.steerRows.length = 0;
        this.steeredRows = [];
        this.opener = undefined;
        this.bubble = undefined;
        this.unrun = true;
        return patches;
    }

    // Routes a frame from a child stream onto the card that spawned it: its calls and its thinking, never its prose,
    // which is the child's own and reaches the parent as the call's result. A spawning call absent from this stream means
    // there is nothing to nest under, so the frame is dropped.
    private applyChild(event: AgentEvent, parent: string): TranscriptPatch[] {
        const place = this.cards.get(parent);
        if (place === undefined) {
            return [];
        }
        // Only the new words travel: the card whole, children and all, would go out again for every token.
        if (event.kind === "thinking") {
            if (event.text.length === 0) {
                return [];
            }
            place.tool.thinking = `${place.tool.thinking ?? ""}${event.text}`;
            return [{ op: "toolThinking", index: place.row, id: parent, text: event.text }];
        }
        if (event.kind === "tool_call") {
            const child = cardOf(event, this.now?.());
            (place.tool.children ??= []).push(child);
            this.cards.set(child.id, { tool: child, row: place.row, parent });
            this.claimById(child);
            return [{ op: "tool", index: place.row, tool: structuredClone(child), parent }];
        }
        return [];
    }

    // A subagent starts: on its card when that is known, else held until a card claims it. A later birth under the same
    // id (a follow-up turn of the same subagent) starts its card's state over.
    private subagentBorn(event: Extract<AgentEvent, { kind: "subagent" }>): TranscriptPatch[] {
        const { kind: _kind, id, subagentKind, ...rest } = event;
        const born: TranscriptSubagent = { ...rest, kind: subagentKind, status: "running" };
        const card = this.cardOfSubagent(id);
        if (card === undefined) {
            this.unplaced.set(id, born);
            return [];
        }
        return this.patchCard(card, (tool) => this.place(tool, id, born));
    }

    // A subagent moves: present fields replace, absent ones leave it alone, as in tool_call_update; one still waiting for
    // its card moves where it waits.
    private subagentMoved(event: Extract<AgentEvent, { kind: "subagent_update" }>): TranscriptPatch[] {
        const { kind: _kind, id, ...patch } = event;
        const moved = defined(patch) as Partial<TranscriptSubagent>;
        const card = this.cardOfSubagent(id);
        if (card !== undefined) {
            return this.patchCard(card, (tool) => {
                if (tool.subagent !== undefined) {
                    tool.subagent = { ...tool.subagent, ...moved };
                }
            });
        }
        const waiting = this.unplaced.get(id);
        if (waiting !== undefined) {
            this.unplaced.set(id, { ...waiting, ...moved });
        }
        return [];
    }

    // The card a subagent's frames land on: the one already carrying it, else the one sharing its id (an in-process
    // subagent is named by the call that started it); undefined while the call that started it has not yet named it.
    private cardOfSubagent(id: string): string | undefined {
        return this.placed.get(id) ?? (this.cards.has(id) ? id : undefined);
    }

    // Puts a subagent on the card that started it. Its own id rides along only where it differs from the card's, so the
    // card can still name it to the roster, `wait` and its own page.
    private place(tool: TranscriptTool, id: string, subagent: TranscriptSubagent): void {
        const { id: _id, ...state } = subagent;
        tool.subagent = id === tool.id ? state : { ...state, id };
        this.placed.set(id, tool.id);
        this.unplaced.delete(id);
    }

    // A card appearing under the id a subagent was already heard by: the stream said the child before the call.
    private claimById(tool: TranscriptTool): void {
        const waiting = this.unplaced.get(tool.id);
        if (waiting !== undefined) {
            this.place(tool, tool.id, waiting);
        }
    }

    // A call whose result names a subagent still waiting for its card is the call that started it. A card carries one
    // subagent, so one that already has its own claims nothing more.
    private claimByResult(tool: TranscriptTool): void {
        if (this.unplaced.size === 0 || tool.subagent !== undefined) {
            return;
        }
        const words = resultWords(tool);
        for (const [id, waiting] of this.unplaced) {
            if (words.includes(id)) {
                this.place(tool, id, waiting);
                return;
            }
        }
    }

    // Returns the bubble frames write to, opening a fresh assistant row when the last one was retired or has a message
    // under it, which whatever comes next belongs beneath.
    private open(): [number, TranscriptPatch[]] {
        this.writing = false;
        if (this.bubble !== undefined && this.bubble === this.rows.length - 1) {
            return [this.bubble, []];
        }
        const row: TranscriptRow = { role: "assistant", text: "", ...(this.now === undefined ? {} : { openedAt: this.now() }) };
        this.rows.push(row);
        this.bubble = this.rows.length - 1;
        return [this.bubble, [{ op: "append", row: structuredClone(row) }]];
    }

    // The bubble the model's next words go into: the one it is mid-block in, even under a message that landed meanwhile.
    private openProse(): [number, TranscriptPatch[]] {
        const at: [number, TranscriptPatch[]] = this.writing && this.bubble !== undefined ? [this.bubble, []] : this.open();
        this.writing = true;
        return at;
    }

    // Dates what a bubble is about to say, where a thought or a call opened it earlier: a bubble opened just now is dated
    // by its opening, and one already mid-sentence keeps the moment its words began.
    private says(index: number, opened: readonly TranscriptPatch[]): number | undefined {
        const row = this.rows[index]!;
        if (this.now === undefined || opened.length > 0 || row.text !== "") {
            return undefined;
        }
        row.saidAt = this.now();
        return row.saidAt;
    }

    // The prose block is over. One with no prose has no boundary; retiring here would split a card from its report.
    private endBlock(): TranscriptPatch[] {
        this.writing = false;
        if (this.bubble !== undefined && this.rows[this.bubble]!.text.length > 0) {
            this.bubble = undefined;
        }
        return [];
    }

    // Takes the last of its words back and leaves the bubble they stood in open, so the same message said again goes there.
    private unsay({ text, thinking }: Extract<AgentEvent, { kind: "unsaid" }>): TranscriptPatch[] {
        const patches: TranscriptPatch[] = [];
        let [words, thoughts] = [text, thinking];
        for (let index = this.rows.length - 1; index >= 0 && (words > 0 || thoughts > 0); index -= 1) {
            const row = this.rows[index]!;
            const said = Math.min(words, row.text.length);
            const thought = Math.min(thoughts, row.thinking?.length ?? 0);
            if (row.role !== "assistant" || (said === 0 && thought === 0)) {
                continue;
            }
            patches.push(...this.closeBubble());
            row.text = row.text.slice(0, row.text.length - said);
            if (row.text === "") {
                delete row.saidAt;
            }
            if (thought > 0) {
                row.thinking = row.thinking!.slice(0, -thought);
            }
            [words, thoughts] = [words - said, thoughts - thought];
            this.bubble = index;
            this.writing = true;
            patches.push(this.replace(index));
        }
        return patches;
    }

    // Retires the open bubble; one that ended empty is dropped rather than kept as a row, unless a message stands under it,
    // so nothing above shifts.
    private closeBubble(): TranscriptPatch[] {
        const index = this.bubble;
        this.bubble = undefined;
        this.writing = false;
        if (index === undefined) {
            return [];
        }
        if (!empty(this.rows[index]!) || index !== this.rows.length - 1) {
            return [];
        }
        this.rows.splice(index, 1);
        return [{ op: "drop", index }];
    }

    // Pushes a row that is not the open bubble; closes the bubble first so order stays: what came before, then this.
    private pushRow(given: TranscriptRow): TranscriptPatch[] {
        return [...this.closeBubble(), ...this.addRow(given)];
    }

    // A message said into the turn: under the block being written, which goes on above it, else after everything said.
    private pushSteer(given: TranscriptRow): TranscriptPatch[] {
        return this.writing ? this.addRow(given) : this.pushRow(given);
    }

    // A row other than a user's is stamped with when it landed, unless it came with its own moment.
    private addRow(given: TranscriptRow): TranscriptPatch[] {
        const row = given.role === "user" || given.openedAt !== undefined || this.now === undefined ? given : { ...given, openedAt: this.now() };
        this.rows.push(row);
        return [{ op: "append", row: structuredClone(row) }];
    }

    // A card takes the open bubble and closes it; `into` reuses an existing row (a plan's own prose) instead of opening
    // a new one.
    private park(requestId: string, cards: TranscriptRequests, into?: number): TranscriptPatch[] {
        // One card is one row: raised again under the id it already holds, it is put back where it stands, never drawn
        // a second time beneath.
        const standing = this.parked.get(requestId);
        if (standing !== undefined) {
            Object.assign(this.rows[standing]!, cards);
            return [this.replace(standing)];
        }
        const [index, opened] = into === undefined ? this.open() : [into, []];
        this.says(index, opened);
        Object.assign(this.rows[index]!, cards);
        this.bubble = undefined;
        this.parked.set(requestId, index);
        return [...opened, this.replace(index)];
    }

    private patchParked(requestId: string, mutate: (row: TranscriptRow) => void): TranscriptPatch[] {
        const index = this.parked.get(requestId);
        if (index === undefined) {
            return [];
        }
        mutate(this.rows[index]!);
        return [this.replace(index)];
    }

    private patchCard(id: string, mutate: (tool: TranscriptTool) => void): TranscriptPatch[] {
        const place = this.cards.get(id);
        if (place === undefined) {
            return [];
        }
        mutate(place.tool);
        return [{ op: "tool", index: place.row, tool: structuredClone(ownFields(place.tool)), ...(place.parent === undefined ? {} : { parent: place.parent }) }];
    }

    // The rebase notice, less what a resolve turn was sent to fix: that turn opens because the branch couldn't rebase, so
    // saying so again one row under its own errand only repeats it. What did move is still told.
    private synced(sync: SyncFacts | undefined, base: string): TranscriptPatch[] {
        if (sync === undefined) {
            return [];
        }
        const opener = this.opener === undefined ? undefined : this.rows[this.opener];
        const told = opener !== undefined && isLandConflict(opener.text) ? { ...sync, blocked: [] } : sync;
        // The base is named only where the line says it (a mid-turn catch-up); every other row stays as it was.
        const named = told.cause === `between-tools` && base !== `` ? base : undefined;
        const text = syncLine(told, named);
        const blocked = told.blocked.length > 0 ? told.blocked.join(`, `) : undefined;
        const params = { commits: told.commits, blocked, cause: told.cause, base: named };
        return text === "" ? [] : this.pushRow({ role: "notice", text, noticeCode: noticeCode({ code: "synced", params }) });
    }

    private stampOpener(mutate: (row: TranscriptRow) => void, index: number | undefined = this.opener): TranscriptPatch[] {
        if (index === undefined) {
            return [];
        }
        mutate(this.rows[index]!);
        return [this.replace(index)];
    }

    private replace(index: number): TranscriptPatch {
        return { op: "replace", index, row: structuredClone(this.rows[index]!) };
    }
}

/** Folds a whole turn at once: opening rows, every frame, and how it ended; what a settled turn reads back as. */
export const foldTurn = (opening: readonly TranscriptRow[], events: readonly AgentEvent[], ending: TurnEnding = "settled"): TranscriptRow[] => {
    const fold = new TranscriptFold(opening);
    for (const event of events) {
        fold.apply(event);
    }
    fold.finish(ending);
    return fold.rows;
};

// A patch that changes the row it names, rather than adding one or taking one away.
export type RowPatch = Exclude<TranscriptPatch, { op: "append" | "drop" }>;

/**
 * What one patch makes of the row it names: the one rule every copy of a run's rows follows (a window drawing the run,
 * the run log a restart folds back, this module's own replay), so no copy can draw a change its own way. `tool` upserts
 * by id anywhere in the tree, top-level or nested alike. Every field the patch does not name is kept, a window's own
 * marks on the row included; `replace` is the row whole.
 */
export const patchedRow = <R extends TranscriptRow>(row: R, patch: RowPatch): R | TranscriptRow => {
    switch (patch.op) {
        case "replace":
            return patch.row;
        case "text":
            return { ...row, text: `${row.text}${patch.text}`, ...(patch.at === undefined ? {} : { saidAt: patch.at }) };
        case "thinking":
            return { ...row, thinking: `${row.thinking ?? ""}${patch.text}` };
        case "toolThinking":
            return { ...row, tools: [...appendToolThinking(row.tools ?? [], patch.id, patch.text)] };
        case "tool":
            return { ...row, tools: upsertTool(row.tools ?? [], patch.tool, patch.parent) };
    }
};

/** Applies one patch to a row list; only what the patch names moves (patchedRow). */
export const applyTranscriptPatch = (rows: readonly TranscriptRow[], patch: TranscriptPatch): TranscriptRow[] => {
    if (patch.op === "append") {
        return [...rows, patch.row];
    }
    if (patch.op === "drop") {
        return rows.filter((_row, index) => index !== patch.index);
    }
    const next = [...rows];
    const row = next[patch.index];
    if (row !== undefined) {
        next[patch.index] = patchedRow(row, patch);
    }
    return next;
};

// Appends a delegated subagent's reasoning onto the card with this id, wherever it nests.
const appendToolThinking = (tools: readonly TranscriptTool[], id: string, text: string): readonly TranscriptTool[] =>
    mapTool(tools, id, (card) => ({ ...card, thinking: `${card.thinking ?? ""}${text}` }));

// Replaces the tool with this id anywhere in the tree, keeping the nested calls and thinking it already holds, or appends
// it under `parent`, or at top level with no parent or no match.
const upsertTool = (tools: readonly TranscriptTool[], tool: TranscriptTool, parent: string | undefined): TranscriptTool[] => {
    const replaced = mapTool(tools, tool.id, (current) => ({
        ...tool,
        ...(current.children === undefined ? {} : { children: current.children }),
        ...(current.thinking === undefined ? {} : { thinking: current.thinking }),
    }));
    if (replaced !== tools) {
        return [...replaced];
    }
    if (parent !== undefined) {
        const nested = mapTool(tools, parent, (card) => ({ ...card, children: [...(card.children ?? []), tool] }));
        if (nested !== tools) {
            return [...nested];
        }
    }
    return [...tools, tool];
};

// Applies `fn` to the tool with `id` anywhere in the tree; copies only arrays on a changed branch, so an unrelated
// subtree keeps its identity without allocating an array for every streamed update.
export const mapTool = (tools: readonly TranscriptTool[], id: string, fn: (tool: TranscriptTool) => TranscriptTool): readonly TranscriptTool[] => {
    let next: TranscriptTool[] | undefined;
    for (let index = 0; index < tools.length; index += 1) {
        const tool = tools[index]!;
        if (tool.id === id) {
            (next ??= [...tools])[index] = fn(tool);
            continue;
        }
        if (tool.children !== undefined) {
            const children = mapTool(tool.children, id, fn);
            if (children !== tool.children) {
                (next ??= [...tools])[index] = { ...tool, children: [...children] };
            }
        }
    }
    return next ?? tools;
};
