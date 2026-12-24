import { ref, shallowRef } from "vue";
import { orRefusal, SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import type { AttachEntry, TurnContext } from "../../../../client/sandbox/streams/turnStream";
import type { TurnSettings } from "../../run/turnRequest";
import { heldRouting } from "../queueCalls";
import type { TurnHost } from "../turnHost";

/* A PICK MADE WHILE A TURN IS STILL BEING PREPARED MOVES THE TURN (2026-12-24). Nothing of it has left for its provider
   yet, so the sandbox calls it back and starts it again on the pick (agent.rerouteTurn), as a run of its own. To this
   chat it is one turn throughout: the message stays where it stands while the first run goes, the working line goes on,
   and the new run is followed over the same message. Refused once the request has left: the pick is then the next turn's,
   as any pick under a live turn is. */

// What a move changes of a turn, compared to tell a pick that changes nothing: who serves it, and at what effort.
const servedBy = ({ agent, harness, model, effort, account }: TurnSettings): string => JSON.stringify([agent, harness, model, effort, account]);

// Whether an entry is a called-back run taking its rows away, which the run after it draws again.
const clears = (entry: AttachEntry): boolean => (entry.kind === `patch` ? entry.patch.op === `drop` : entry.fact.kind === `unsent`);

export class TurnMove {
    // What the live turn went out on, once this window sent or moved it.
    private on: TurnSettings | undefined;
    // The move being asked, and the run the turn goes on as, from the answer until this window follows it (`next`).
    private asking: Promise<void> | undefined;
    private onto: string | undefined;
    // A pick made since it was asked.
    private again = false;
    // The runs this turn has moved off, and what they said as they went, for a move that comes to nothing.
    private readonly left = new Set<string>();
    private withheld: (() => void)[] = [];
    // The first row of the turn here, which the run it moves to is drawn over.
    drawn: number | undefined;
    // The message being moved: in the sandbox's queue for a moment on its way, where this chat does not show it twice.
    readonly carrying = shallowRef<string | undefined>();
    /** A move is on its way, so the card's own `picked` is still the pick before it (heardPicks.ts). */
    readonly moving = ref(false);

    constructor(
        private readonly host: TurnHost,
        // The turn now runs on these settings; or it does not, and the pick is for the next one.
        private readonly moved: (settings: TurnSettings) => void,
        private readonly stayed: () => void,
    ) {}

    /** A turn opened here on `settings`, or was attached to (undefined). */
    begin(settings: TurnSettings | undefined): void {
        this.on = settings;
        this.left.clear();
        this.withheld = [];
        this.drawn = undefined;
        this.onto = undefined;
    }

    /** The run a press on `run` means, once any move being asked is answered: at once where none is. */
    standing<T>(run: string, act: (run: string) => Promise<T>): Promise<T> {
        return this.asking === undefined ? act(this.onto ?? run) : this.asking.then(() => act(this.onto ?? run));
    }

    /** The run to follow after the one that just ended; undefined for a turn that is over. */
    async next(): Promise<string | undefined> {
        await this.asking;
        const { onto } = this;
        this.onto = undefined;
        return onto;
    }

    /** Whose rows the turn's are now, for a run it has moved to. */
    get served(): Partial<Pick<TurnContext, "provider" | "account" | "harness">> {
        return this.left.size === 0 || this.on === undefined ? {} : { provider: this.on.agent, account: this.on.account, harness: this.on.harness };
    }

    /** Moves the turn, live as `run`, onto what the composer holds. */
    start(run: string): void {
        if (this.asking !== undefined) {
            this.again = true;
            return;
        }
        const opener = this.host.transcript.messages.value.find((message) => message.run === run);
        this.drawn ??= opener?.id;
        this.carrying.value = opener?.messageId;
        this.moving.value = true;
        this.asking = this.ask(this.onto ?? run).finally(() => {
            this.asking = undefined;
            this.carrying.value = undefined;
            this.moving.value = false;
        });
    }

    /** Whether an entry of the live turn is kept back: a run being moved off takes its rows with it, and this chat keeps them. */
    withholds(entry: AttachEntry, { run }: TurnContext, draw: () => void): boolean {
        if (!clears(entry) || (this.asking === undefined && !this.left.has(run))) {
            return false;
        }
        this.withheld.push(draw);
        return true;
    }

    private async ask(run: string): Promise<void> {
        const { host } = this;
        let at = run;
        do {
            // One press can make two picks (a model, and the loop it runs through): they are one move.
            await Promise.resolve();
            this.again = false;
            const settings = host.selection.turnSettings();
            if (this.on !== undefined && servedBy(settings) === servedBy(this.on)) {
                continue;
            }
            const answer = await orRefusal(
                sandboxRpc.agent.rerouteTurn(
                    { conversationId: host.conversationId, run: at, routing: heldRouting(settings, host.session.value, {}) },
                    { context: { at: host.box.value } },
                ),
                // allow(silent-catch): a sandbox out of reach moved nothing, so the turn goes on where it was, as after a refusal.
            ).catch(() => undefined);
            if (answer === undefined || answer instanceof SandboxHttpError) {
                // Called back and not started again, the turn's words wait in the queue, and what it said going is true.
                for (const draw of this.withheld.splice(0)) {
                    draw();
                }
                this.stayed();
                return;
            }
            this.left.add(at);
            this.withheld = [];
            at = answer.run;
            this.onto = at;
            this.on = settings;
            this.moved(settings);
        } while (this.again);
    }
}
