import { type AgentEvent, isTurnFact, type TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import { isParkKind, type ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { isAnsweredAlone, isRestorableRequest, type ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { TranscriptPatch, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { withClippedTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { isNeedId } from "@intentic/sandbox-contract/schemas/needs";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { type FoldStanding, TranscriptFold, type TurnEnding } from "@intentic/sandbox-contract/transcript-fold";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { Logger } from "pino";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { type AttachedRun, type AttachEntry, type AttachHead, claimRun, freeRun, type LiveRun, RUN_RETAINED_MS, RUNS, wordsOver } from "../../../conversations/actor/conversation-holdings.js";
import type { BeginRefusal } from "../../../conversations/actor/conversation-decide.js";
import type { QueuedItem } from "../../../conversations/actor/conversation-queue.js";
import { Departure } from "../../../conversations/departure/departure.js";
import type { DomainEvents } from "../../../seams/domain-events.js";
import type { ConversationTurn, OpeningWords, RoutedTurn, TurnStarter } from "../../../seams/turn-starter.js";
import { forgetTurnWaits } from "../../../seams/turn-time/turn-waits.js";
import type { JournalledTurn } from "../../../store/journals/turn-journal.js";
import { opt } from "../../../opt.js";
import { commandListOf, recordCommands } from "../../providers/agent-commands.js";
import { Mailbox } from "../../../seams/frame-backlog.js";
import { turnPulseOf } from "./turn-pulse.js";
import { notedArtifacts, type RecordPorts, settleRecord, type TurnArtifacts } from "./settle/settle-record.js";
import { ENDED_FAILURE_CHARS, endingOf, startedByOf } from "./settle/run-lines.js";
import { settledOf } from "./settle/turn-closing.js";
import { StandingFacts } from "./attach/standing-facts.js";
import { planAnswerRows } from "./plan-answer.js";
import { NO_RUN_LOG, type RunLog, type RunLogHead, type RunMark } from "../../../sessions/run-log.js";
import { type Held, TakeoverFailed } from "../held/held.js";
import { RunRowIds } from "@intentic/sandbox-contract/ids/run-row-ids";

// Turn execution decoupled from any client connection: POST /agent starts a run, folds the transcript frame by frame,
// and any number of clients attach to it live. Holds rows, not frames; each run is held by its conversation's actor
// (RUNS), retained briefly past its settle so a late attach still finds it, then reports NOT_FOUND.

// The two moments a turn's starter might want reported: when it parks and when it settles. This module knows only WHEN;
// the starter owns the wording and whether to send at all.
export interface TurnObserver {
    // Agent waits on the user on any card it can park on, named by its request id; may fire several times.
    readonly awaiting: (kind: ParkKind, requestId: string) => void;
    // Run ended, exactly once; `error` only for a real failure, a /agent/stop abort settles as a clean "done".
    readonly settled: (outcome: { readonly ok: boolean; readonly error?: string }, closing: string) => void;
}

// The card a frame parks the turn on: every frame of a parking kind names the request it waits on, but for one the sandbox
// has answered already, which waits on nobody.
const parkingCard = (event: AgentEvent): { readonly kind: ParkKind; readonly requestId: string } | undefined =>
    isParkKind(event.kind) && "requestId" in event && !isAnsweredAlone(event) ? { kind: event.kind, requestId: event.requestId } : undefined;

export class TurnRun implements LiveRun {
    // Whether the turn journal holds it; the unjournalled door (a loop's iteration) says otherwise as it starts it.
    journalled = true;
    speaker: TurnSpeaker | undefined;
    private finishedAt: number | undefined;
    // Set once the settled run is on the record (or its write is over, landed or not): what ends its followers' streams.
    private isRecorded = false;
    private readonly fold: TranscriptFold;
    // Each row's own id, kept in step with the fold's rows (the contract's ids/run-row-ids.ts).
    private readonly rowIds: RunRowIds;
    // Facts as they stand, replayed to every attach so a late window learns which session and branch the turn is on.
    private readonly facts = new StandingFacts();
    private seq = 0;
    private readonly followers = new Set<Mailbox<AttachEntry>>();
    private readonly listeners = new Set<Mailbox<AgentEvent>>();
    private waiters: (() => void)[] = [];
    // Resolved once the settled run's durable transcript is written (or was not to be) and its journal entry is gone.
    private markRecorded: () => void = () => undefined;
    // Hears every patch the run publishes, as it publishes it: the run log a restart reads back (sessions/run-log.ts).
    tap: ((patches: readonly TranscriptPatch[]) => void) | undefined;
    // Hears every frame once it is folded, whoever pushed it: the pump, or a gate raising its card outside the turn.
    watch: ((event: AgentEvent) => void) | undefined;
    private readonly recorded = new Promise<void>((resolve) => {
        this.markRecorded = resolve;
    });
    // Aborted by a stop, whatever the turn has got to; the turn runs under its signal.
    private readonly cancelling = new AbortController();
    readonly departure: Departure;
    readonly said: Omit<QueuedItem, "revision">[] = [];
    stored: Promise<unknown> | undefined;

    constructor(
        // The user's message the turn opens with, or the notice standing in for a repeated one; for a run carried on
        // after a restart, everything it had drawn.
        opening: readonly TranscriptRow[],
        readonly startedAt = Date.now(),
        // Minted here, unless this run carries on one a restart cut (RunOptions.continues): a window showing that run
        // finds it by this id and redraws it in place, where a new id would draw it a second time beneath.
        readonly id: string = crypto.randomUUID(),
        // What the fold that drew `opening` knew beside it, for a run whose agent is still at work (agent/run/held).
        standing?: FoldStanding,
    ) {
        // The live fold, on the daemon's clock: what dates each card and bubble in the record (TranscriptFold's `now`).
        this.fold = new TranscriptFold(opening, Date.now, standing);
        // A run carried on after a restart keeps the ids its rows were drawn under, which the windows showing it hold.
        this.rowIds = new RunRowIds(opening);
        this.departure = new Departure(id, (gone) => (gone ? this.push({ kind: "sent" }) : this.publish(this.fold.finish("unsent"), { kind: "unsent" })));
    }

    // Whose words it answers, and whether the journal holds it: said once, as it starts.
    begunBy(speaker: TurnSpeaker | undefined, journalled: boolean): void {
        this.speaker = speaker;
        this.journalled = journalled;
    }

    get signal(): AbortSignal {
        return this.cancelling.signal;
    }

    cancel(): void {
        this.cancelling.abort();
    }

    get done(): boolean {
        return this.finishedAt !== undefined;
    }

    get onRecord(): boolean {
        return this.isRecorded;
    }

    // True once the run is finished AND past retention; attach then reports NOT_FOUND and the map entry drops.
    expired(now: number): boolean {
        return this.finishedAt !== undefined && now - this.finishedAt > RUN_RETAINED_MS;
    }

    // The transcript as it stands, live: what the record keeps once whole, and what a reopened tab draws meanwhile.
    // Stamped on the way out, the one place a row leaves this run, so every copy of it says which run made it and a
    // client redrawing the run knows where it already sits.
    get rows(): readonly TranscriptRow[] {
        return this.fold.rows.map((row, index) => ({ ...row, run: this.id, rowId: this.rowIds.at(index) }));
    }

    get rowCount(): number {
        return this.fold.rows.length;
    }

    // What the fold knows beside its rows, which a daemon that goes on with this run's agent needs (agent/run/held).
    get standing(): FoldStanding {
        return this.fold.standing;
    }

    // Rows where the user's mid-turn messages landed, for the anchors filed under them at settlement.
    get steerRows(): readonly number[] {
        return this.fold.steerRows;
    }

    // Whether this turn was refused before it ran, with its message handed back to the conversation's queue; such a run
    // is not written down (see the settle below).
    get ranNothing(): boolean {
        return this.fold.ranNothing;
    }

    get handsBack(): boolean {
        return this.fold.handsBack;
    }

    // Whether this frame turns the whole turn away at the door, asked before it is pushed (TranscriptFold.turnedAway).
    turnedAway(event: AgentEvent): boolean {
        return this.fold.turnedAway(event);
    }

    metrics(): { readonly rows: number; readonly followers: number } {
        return { rows: this.fold.rows.length, followers: this.followers.size };
    }

    push(event: AgentEvent): void {
        // One called back took its rows with it: what it says while it unwinds is drawn nowhere.
        if (!this.departure.calledBack) {
            const notes = planAnswerRows(this.fold.rows, event);
            this.publish([...this.fold.apply(event), ...notes.flatMap((row) => this.fold.note(row))], isTurnFact(event) ? event : undefined);
        }
        for (const listener of this.listeners) {
            listener.push(event);
        }
        this.watch?.(event);
        // An answer is proof its request left, however it went.
        if (this.departure.here && this.fold.rows.some((row) => row.role === "assistant")) {
            this.departure.left();
        }
    }

    // A frame the rows hold already, of an agent an earlier daemon heard it from: it draws nothing, and says again what no
    // row says (a fact, what a card still running shows).
    hearAgain(event: AgentEvent): void {
        this.fold.recall(event);
        if (isTurnFact(event)) {
            this.publish([], event);
        }
    }

    // A row the daemon writes on the turn's behalf (a decision's notice, feedback answering a card).
    note(row: TranscriptRow): void {
        this.publish(this.fold.note(row));
    }

    // The run's last rows, and the end of its hold on the conversation. Its followers' streams stay open until it is on
    // the record too (recordedNow): a reader that asks the record for the run once its stream ends then finds it there.
    // One called back before its request left ends unsent, however its unwinding went.
    finish(ending: TurnEnding = "settled"): void {
        this.departure.over();
        this.publish(this.fold.finish(this.departure.calledBack ? "unsent" : ending));
        this.finishedAt = Date.now();
        this.wake();
    }

    // The artifacts its rows name and the ones it left, told to its followers as any change to a row is.
    noteArtifacts(found: TurnArtifacts): void {
        this.publish(notedArtifacts(this.fold.rows, found));
    }

    // Resolves once the run has finished: its last frame is folded and it no longer holds the conversation. Stop uses this
    // as its acknowledgement boundary. The durable transcript may still be being written then (waitUntilRecorded).
    async waitUntilFinished(): Promise<void> {
        while (!this.done) {
            await new Promise<void>((resolve) => {
                this.waiters.push(resolve);
            });
        }
    }

    /**
     * Resolves once the settled run is on the record: its transcript written and its journal entry gone. What follows
     * this run in its conversation and writes the record too waits for this, or its rows land above this run's: a parked
     * turn's answer started on waitUntilFinished was recorded before the work it answered on a loaded machine.
     */
    waitUntilRecorded(): Promise<void> {
        return this.recorded;
    }

    /**
     * @internal The pump's own end: everything a settled run writes is written, or failed to be. Only now do its streams
     * end, so `end` on an attach means every row was delivered AND the record holds them (unless its write failed, which
     * the next writer of this conversation's record makes good).
     */
    recordedNow(): void {
        this.isRecorded = true;
        for (const follower of this.followers) {
            follower.close();
        }
        for (const listener of this.listeners) {
            listener.close();
        }
        this.markRecorded();
    }

    // Attach: rows and facts so far on the head, then everything that lands from this instant on. Head and subscription
    // are taken in one synchronous step, so nothing lands between the snapshot and the first live entry. A follower whose
    // connection aborts is let go at once; one that falls behind ends with `fellBehind`'s error, and `cut` with the caller's.
    attach(fellBehind: () => Error, signal?: AbortSignal): AttachedRun {
        const mailbox: Mailbox<AttachEntry> = new Mailbox<AttachEntry>(this.facts.replay(), { failure: fellBehind, onCut: () => this.followers.delete(mailbox) });
        const abandon = (): void => {
            this.followers.delete(mailbox);
            mailbox.close();
        };
        const head: AttachHead = {
            kind: "attached",
            run: this.id,
            startedAt: this.startedAt,
            seq: this.seq,
            rows: this.rows.map((row) => structuredClone(row)),
            ...opt("unsent", this.departure.here ? (true as const) : undefined),
        };
        // A run finished but not yet recorded keeps a late follower too: its head is the whole run, and its end comes with
        // the record.
        if (this.isRecorded || signal?.aborted === true) {
            mailbox.close();
        } else {
            this.followers.add(mailbox);
            signal?.addEventListener("abort", abandon, { once: true });
        }
        return {
            head,
            entries: mailbox.drain(() => {
                this.followers.delete(mailbox);
                signal?.removeEventListener("abort", abandon);
            }),
            cut: (error) => mailbox.cut(error),
        };
    }

    // Raw frames from this instant on, for the daemon's own readers of a turn (a child's supervisor, a loop); nothing
    // before now. Ends once the run is on the record, like an attach.
    frames(): AsyncGenerator<AgentEvent> {
        const mailbox = new Mailbox<AgentEvent>([], undefined);
        if (this.isRecorded) {
            mailbox.close();
        } else {
            this.listeners.add(mailbox);
        }
        return mailbox.drain(() => this.listeners.delete(mailbox));
    }

    private publish(patches: readonly TranscriptPatch[], fact?: TurnFact): void {
        // The delta half of the stamp the `rows` getter puts on the snapshot: a row reaching a client by patch is no less
        // this run's, and names itself as every other copy of it does.
        const stamped = patches.map((patch) => this.rowIds.stamp(patch, this.id));
        for (const patch of stamped) {
            this.deliver({ kind: "patch", seq: ++this.seq, patch });
        }
        if (stamped.length > 0) {
            this.tap?.(stamped);
        }
        if (fact !== undefined) {
            const entry = { kind: "fact", seq: ++this.seq, fact } as const;
            this.facts.add(entry);
            this.deliver(entry);
        }
    }

    private deliver(entry: AttachEntry): void {
        for (const follower of this.followers) {
            follower.push(entry);
        }
    }

    private wake(): void {
        const waiting = this.waiters;
        this.waiters = [];
        for (const resolve of waiting) {
            resolve();
        }
    }
}

// A refusal whose turn the daemon keeps whole: `ran: false`, since a door refusal is decided before any request.
const heldWhole = (event: AgentEvent): AgentEvent => (event.kind === "error" ? { ...event, held: { ran: false } } : event);

/** A run a restart cut, carried on as itself. */
export interface ContinuedRun {
    readonly id: string;
    readonly startedAt: number;
    readonly rows: readonly TranscriptRow[];
    // Where its agent stood as `rows` did, for one still at work or only just done (agent/run/held).
    readonly mark?: RunMark;
    // The cards it was waiting on, which its journal entry keeps until each is raised again.
    readonly parked?: readonly ParkedRequest[];
    // Its session, for an agent that is in it already and says so again only later.
    readonly sessionId?: string | undefined;
}

// Everything a run needs beyond the turn; every field optional, since the turn must run without any of them.
export interface RunOptions extends RecordPorts {
    readonly observer?: TurnObserver;
    // Whether the in-flight turn is written down so a daemon death doesn't lose it: filed with the conversation's actor,
    // whose `begin` writes it with the turn's opening entry (turn-journal.ts).
    readonly journalled?: boolean;
    // What the transcript opens with, at start time; built by whoever holds the prompt (turn-transcript.ts).
    readonly opening?: (startedAt: number) => readonly TranscriptRow[];
    // The run a restart cut while it waited on a person, carried on as itself (turn-resume.ts, rehydrateParkedTurn): its
    // id, its start, and the rows it had drawn, which stand in for `opening`. Absent, the run is a new one.
    readonly continues?: ContinuedRun;
    // Holds the run's agent outside this daemon, or goes on with one that is (agent/run/held).
    readonly hold?: (run: Pick<TurnRun, "id">) => Held | undefined;
    // The turn journal does not hold it, but its starter's own does, and records it at boot (DetachedRunOptions): it keeps a
    // log as a journalled run does.
    readonly logged?: boolean;
    // Opens the log such a run's rows are written to as they are drawn (sessions/run-log.ts), what a boot after a death
    // mid-turn records the turn from.
    readonly log?: (head: RunLogHead, from?: RunMark) => RunLog;
    // Side-channel prep that must precede the provider; its failure may cost persistence, never the turn itself.
    readonly before?: Promise<unknown>;
    // Names the provider, model and knobs the turn's role or run role pins (turn-routing.ts), asked of the turn as it was
    // sent after the run is claimed, so the door still answers at once and its starter reads the frames from the first one. The pump waits for
    // it; the provider runs the routed turn, and a journalled run's entry is written again with it. A failure to route is
    // the turn's own failure. Absent, the turn is already as it will run.
    readonly route?: (turn: ConversationTurn) => Promise<RoutedTurn>;
    // How many boots already re-ran this turn, so a resume that dies again isn't resumed a third time; starts at 0.
    readonly attempts?: number;
    // The words the turn opens on (StartOptions.words), kept on disk by its claim until its `begin` stores it.
    // `comesBack`: a turn the door turns away gives them back to the queue (carried-words.ts), so they stay until it has.
    readonly words?: OpeningWords & { readonly comesBack: boolean };
    // Keeps a turn turned away at the door when no sender keeps its words: the refusal goes out marked held, so its
    // message stays in the record, and this is handed the turn to hold for a press. Absent, the sender keeps them (the
    // composer behind POST /agent), and the refusal hands them back instead. `said`: what was said into the turn while it
    // waited there, its own to keep too. Answers whether the sandbox sends the turn again by itself, which the run's
    // settle then says (`rerun`), as for a wall whose own frame books a re-run.
    readonly holdTurnedAway?: (turnedAway: {
        readonly input: ConversationTurn;
        readonly said: readonly Omit<QueuedItem, "revision">[];
        readonly run: string;
        readonly code: string | undefined;
    }) => Promise<boolean>;
}

// Where a run is filed and announced: its conversation's actor holds it, and its settle is told to whoever reacts.
export interface RunDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "state">;
    readonly events: Pick<DomainEvents, "publish">;
    // Where the run's accepted and ended lines go; a suite with no logger writes none.
    readonly logger?: Pick<Logger, "info" | "warn">;
}

// What an error frame says of a re-run of this same turn the sandbox booked for itself: when it fires, where known.
const bookedRerun = (event: Extract<AgentEvent, { kind: "error" }>): { readonly at?: number } | undefined => {
    if (event.autoResume !== "scheduled") {
        return undefined;
    }
    return event.nextAt === undefined ? {} : { at: event.nextAt };
};

// Expiry is proactive, or the last completed run in a quiet sandbox would hold its rows forever.
const expireRetained = (deps: RunDeps, conversationId: string, run: TurnRun): void => {
    const runs = deps.conversations.holdings(RUNS);
    const expiry = setTimeout(() => {
        if (runs.get(conversationId) === run) {
            runs.drop(conversationId);
        }
    }, RUN_RETAINED_MS);
    expiry.unref();
};

// A run of its own, opening on what `opening` builds for the instant it starts, or the one a restart cut, carried on.
const newRun = (opening: RunOptions["opening"], continues: RunOptions["continues"], ...begun: Parameters<TurnRun["begunBy"]>): TurnRun => {
    const startedAt = continues?.startedAt ?? Date.now();
    const run = new TurnRun(continues?.rows ?? opening?.(startedAt) ?? [], startedAt, continues?.id, continues?.mark?.standing);
    if (continues !== undefined) {
        // The part a restart cut had been sent, so there is nothing whole left to call back.
        run.departure.left();
    }
    run.begunBy(...begun);
    return run;
};

// The conversation's pulse while it is still this run's: a turn started since keeps its own.
const pulseOfRun = (conversationId: string, run: TurnRun): ReturnType<typeof turnPulseOf> => {
    const pulse = turnPulseOf(conversationId);
    return pulse?.run === run.id ? pulse : undefined;
};

// Starts a detached run for the conversation's turn, or names why not: one is live, or it is archived, which leaves no
// run behind. A thrown turn folds into the transcript as an error, so followers see it settle.
export function startTurnRun(
    deps: RunDeps,
    turnFn: TurnStarter["stream"],
    sent: ConversationTurn,
    { observer, journalled = false, logged = false, opening, continues, hold, transcript, artifacts, log: openLog, before, route, attempts = 0, words, holdTurnedAway }: RunOptions = {},
): TurnRun | BeginRefusal {
    // Routed on the way in (idempotent), for a caller that starts a run without the port.
    let input: RoutedTurn = withRuntimeDefaults(withClippedTitle(sent));
    const run = newRun(opening, continues, sent.speaker, journalled);
    const claimed = claimRun(deps.conversations, input.conversationId, run, { ...opt("words", words?.items), ...opt("opening", words?.opening) });
    if (claimed !== "claimed") {
        return claimed;
    }
    deps.events.publish("run.began", { conversationId: input.conversationId, run: run.id });
    deps.logger?.info(
        {
            conversationId: input.conversationId,
            run: run.id,
            startedBy: startedByOf(input, continues !== undefined),
            provider: input.agent,
            harness: input.harness,
            ...opt("model", input.model === "" ? undefined : input.model),
            ...opt("account", input.account),
            ...opt("errand", input.errand),
            ...(attempts > 0 ? { attempts } : {}),
            ...(journalled ? {} : { journalled: false }),
        },
        "turn accepted",
    );
    // Told to the actor in order, which writes them in order; a failed write costs the journal, never the turn. Each
    // names this run, so its clear cannot take off the record of a run started after it finished.
    const journal = async (event: { readonly kind: "journalled"; readonly entry: JournalledTurn } | { readonly kind: "unjournalled" }): Promise<void> => {
        if (journalled) {
            // a failed journal write costs the journal, never the turn.
            await deps.conversations.send(input.conversationId, { ...event, run: run.id }).settled.catch(() => undefined);
        }
    };
    // Journal entry's live fields; snapshotted synchronously so a rewrite always carries all of them.
    let sessionId = continues?.sessionId;
    const parked: ParkedRequest[] = [...(continues?.parked ?? [])];
    // While a card is up the run's rows ride along, the only copy of them a restart leaves; once none is, they are let go.
    // `settled`: the turn ended but its record did not take it, so a boot records it rather than running it again.
    const journalEntry = async (settled = false): Promise<void> =>
        await journal({
            kind: "journalled",
            entry: {
                kind: "turn",
                turn: input,
                startedAt: run.startedAt,
                attempts,
                ...(sessionId !== undefined ? { sessionId } : {}),
                ...(parked.length > 0 && !settled ? { parked: [...parked] } : {}),
                // Cloned: the fold goes on changing the cards these rows share with it, under a write still queued.
                run: {
                    id: run.id,
                    ...opt("rows", parked.length > 0 || settled ? structuredClone([...run.rows]) : undefined),
                    ...(settled ? { settled: true as const } : {}),
                },
            },
        });
    void journalEntry();
    // No longer in flight, however it ended; only an unseen turn deserves resuming. One whose record did not take it
    // stays journalled as settled, so a boot records it instead of running it again.
    const endJournal = async (recorded: boolean): Promise<void> => await (recorded ? journal({ kind: "unjournalled" }) : journalEntry(true));
    // Restorable cards ride the journal entry while up (handovers excluded) and come off as each resolves, raised by the turn
    // itself through its frames or pushed onto the run. A gate's card is its need's, which stands without the turn. Rewritten
    // once the frame is folded, so the rows it carries already show the card raised or settled.
    let pumping = false;
    run.watch = (event) => {
        if (!pumping) {
            heldRun?.drawnBeside();
        }
        // Raised again by an agent gone on with after a restart: the card it already stands for.
        const again = isRestorableRequest(event) ? parked.findIndex((card) => card.requestId === event.requestId) : -1;
        if (again !== -1) {
            parked.splice(again, 1);
        }
        if (isRestorableRequest(event) && !isNeedId(event.requestId)) {
            parked.push(event);
            void journalEntry();
            return;
        }
        const held = event.kind === "resolved" ? parked.findIndex((card) => card.requestId === event.requestId) : -1;
        if (held !== -1) {
            parked.splice(held, 1);
            void journalEntry();
        }
    };
    // The log a restart records this run from, for a run some journal holds: what it opened on, then every patch.
    const runLog = journalled || logged ? openLog?.({ run: run.id, startedAt: run.startedAt, rows: [...run.rows] }, continues?.mark) : undefined;
    run.tap = runLog?.append;
    const heldRun = journalled ? hold?.(run) : undefined;
    heldRun?.keptBy({ rows: () => run.rowCount, standing: () => run.standing, log: runLog ?? NO_RUN_LOG });
    // An observer is an optional side-channel; a throw from it must not abort an otherwise-fine run.
    const tell = (report: (target: TurnObserver) => void): void => {
        if (observer === undefined) {
            return;
        }
        try {
            report(observer);
        } catch {
            // an observer's own throw is its problem; the run it watches carries on.
        }
    };
    // Asks `route` for the turn the provider runs, once the run is claimed. A turn it moved to another provider or model is
    // said so in the log, and a journalled run's entry is written again with whatever it changed, so a restart resumes the
    // model and session it started on.
    const routed = async (): Promise<void> => {
        if (route === undefined) {
            return;
        }
        const accepted = input;
        // The turn as it was sent: the defaults `accepted` carries would read as a provider the turn chose.
        input = await route(withClippedTitle(sent));
        if (input.agent !== accepted.agent || input.model !== accepted.model) {
            deps.logger?.info(
                { conversationId: input.conversationId, run: run.id, provider: input.agent, ...opt("model", input.model === "" ? undefined : input.model) },
                "turn routed",
            );
        }
        if (input.agent !== accepted.agent || input.model !== accepted.model || input.sessionId !== accepted.sessionId) {
            void journalEntry();
        }
    };
    // Held before it is folded, so the fold keeps the message a refusal at the door would otherwise take back. `again`:
    // the sandbox sends what it held by itself.
    const kept = async (frame: AgentEvent): Promise<{ readonly event: AgentEvent; readonly again: boolean }> => {
        if (holdTurnedAway === undefined || frame.kind !== "error" || !run.turnedAway(frame)) {
            return { event: frame, again: false };
        }
        const again = await holdTurnedAway({ input, said: run.said.splice(0), run: run.id, code: frame.code });
        return { event: heldWhole(frame), again };
    };
    void (async () => {
        // Set by the error frame below (or a provider emitting one mid-stream), read once at settle.
        let failure: string | undefined;
        let code: string | undefined;
        // What that frame says of a re-run of this same turn the sandbox booked for itself, read with it at settle.
        let rerun: { readonly at?: number } | undefined;
        let stopped = false;
        try {
            // A message whose write failed is still its sender's, who was told so (turn-admission.ts): nothing runs on it here.
            await run.stored;
            await before;
            await routed();
            for await (const frame of turnFn(input, run.signal)) {
                const { event, again } = await kept(frame);
                // Every provider republishes its slash commands each turn; cache the latest (agent-commands.ts).
                if (event.kind === "commands") {
                    recordCommands(commandListOf(input.agent, input.harness), event.items);
                }
                // Frames that park the turn on the user; they keep the run's fetch open, so it still looks live.
                const parkedOn = parkingCard(event);
                if (parkedOn !== undefined) {
                    tell((target) => target.awaiting(parkedOn.kind, parkedOn.requestId));
                    // A person may be away for days: what the run drew up to its card goes to disk once it is folded.
                    queueMicrotask(() => void runLog?.flush());
                }
                // Session the provider minted, folded into the journal entry once known; a resume without it starts
                // over. Rewritten once the frame is folded.
                if (event.kind === "session") {
                    sessionId = event.sessionId;
                }
                if (event.kind === "error" && endsTurn(event.code)) {
                    failure = event.message;
                    code = event.code;
                    rerun = bookedRerun(event) ?? (again ? {} : undefined);
                }
                if (heldRun?.replaying === true) {
                    run.hearAgain(event);
                } else {
                    pumping = true;
                    run.push(event);
                    pumping = false;
                }
                if (event.kind === "session") {
                    void journalEntry();
                }
            }
            // A stop while the runtime works ends its stream rather than throwing (stop-grace.ts), so only the run's own
            // signal tells it from a finish. Until 2026-12-28 it read as one: no "Stopped." on the record, and a parent
            // told that the subagent it had stopped "finished".
            stopped = run.signal.aborted && failure === undefined;
        } catch (error) {
            // An abort is /agent/stop, not a failure. Detected by name: DOMException AbortError doesn't extend Error.
            stopped = typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
            // One given up is run again by whoever took it over (agent/run/held/held-attach.ts), so it says nothing of how it ended.
            if (!stopped && !(error instanceof TakeoverFailed)) {
                failure = error instanceof Error ? error.message : "agent turn failed";
                code = undefined;
                run.push({ kind: "error", message: failure });
            }
            run.push({ kind: "done" });
        } finally {
            await run.departure.undo((error) => deps.logger?.warn({ err: error, conversationId: input.conversationId, run: run.id }, "turn called back: something it had changed was not put back"));
            run.finish(stopped ? "stopped" : "settled");
            // Before the conversation is free for its next run, whose own notes these are not.
            forgetTurnWaits(input.conversationId);
            freeRun(deps.conversations, input.conversationId, run);
            expireRetained(deps, input.conversationId, run);
            // Durable transcript, written once the turn is whole, including a settled failure or an abort. Journal deletion
            // is the commit point, so the record goes first and a crash can't lose both. The log then goes, or is kept for
            // whoever writes the record next.
            const recorded = await settleRecord(run, { transcript, artifacts });
            await runLog?.close(recorded);
            const spent = words !== undefined && !(words.comesBack && run.ranNothing);
            // On disk before anybody hears of the ending below (a channel gets its reply, a parent its child's report, a phone
            // its push): a restart that still found the turn or its words there would run them, and answer, a second time.
            // Settled whatever became of them, so what waits on the record is never held for good.
            await Promise.allSettled([endJournal(recorded), ...(spent ? [wordsOver(deps.conversations, input.conversationId, run)] : [])]);
            run.recordedNow();
            const ours = pulseOfRun(input.conversationId, run);
            void heldRun?.over();
            deps.logger?.info(
                {
                    conversationId: input.conversationId,
                    run: run.id,
                    ...opt("turnId", ours?.turnId),
                    outcome: endingOf(run, stopped, failure),
                    durationMs: Math.max(0, Date.now() - run.startedAt),
                    ...opt("failure", failure?.slice(0, ENDED_FAILURE_CHARS)),
                    ...opt("rerunAt", rerun === undefined ? undefined : (rerun.at ?? "unscheduled")),
                    ...opt("upstreamStatus", ours?.upstream?.status),
                },
                "turn ended",
            );
            const settled = settledOf(input, run.rows, { run: run.id, failure, code, stopped, rerun });
            tell((target) => target.settled(failure === undefined ? { ok: true } : { ok: false, error: failure }, settled.closing));
            deps.events.publish("run.settled", settled);
        }
    })();
    return run;
}
