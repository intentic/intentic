import type { Random } from "./kit.js";

/* THE SIMULATED WORLD: one clock, one queue of events in time order (ties by when they were queued), and a network that
   delays, reorders, drops and partitions messages and loses those sent to a crashed party, all drawn from one seeded
   random source, so a seed replays the same run. Faults stop at GST, after which every message between live parties
   arrives within the calm delay: the partial synchrony Tendermint's liveness needs. */

export interface Partition {
    readonly from: number;
    readonly to: number;
    // Parties in different groups cannot reach each other; a party in no group reaches everyone.
    readonly groups: readonly (readonly string[])[];
}

export interface Crash {
    readonly party: string;
    readonly from: number;
    readonly to: number;
}

export interface Faults {
    readonly gst: number;
    readonly dropRate: number;
    readonly delayMin: number;
    readonly delayMax: number;
    // A message's chance of a long delay (up to spikeMax) before GST: what reorders the rest.
    readonly spikeRate: number;
    readonly spikeMax: number;
    readonly partitions: readonly Partition[];
    readonly crashes: readonly Crash[];
    readonly calmMax: number;
}

export interface Actor<P> {
    readonly id: string;
    receive(from: string, payload: P): Promise<void>;
}

interface Event {
    readonly at: number;
    readonly seq: number;
    readonly run: () => Promise<void> | void;
}

// A binary heap of events by (at, seq).
class Queue {
    private readonly items: Event[] = [];
    public get size(): number {
        return this.items.length;
    }
    private less(a: number, b: number): boolean {
        const x = this.items[a];
        const y = this.items[b];
        return x !== undefined && y !== undefined && (x.at < y.at || (x.at === y.at && x.seq < y.seq));
    }
    private swap(a: number, b: number): void {
        const x = this.items[a];
        const y = this.items[b];
        if (x !== undefined && y !== undefined) {
            this.items[a] = y;
            this.items[b] = x;
        }
    }
    public push(event: Event): void {
        this.items.push(event);
        for (let at = this.items.length - 1; at > 0;) {
            const parent = (at - 1) >> 1;
            if (!this.less(at, parent)) {
                break;
            }
            this.swap(at, parent);
            at = parent;
        }
    }
    public pop(): Event | undefined {
        const top = this.items[0];
        const last = this.items.pop();
        if (top === undefined || last === undefined || this.items.length === 0) {
            return top;
        }
        this.items[0] = last;
        for (let at = 0; ;) {
            const left = at * 2 + 1;
            const right = left + 1;
            let best = at;
            if (left < this.items.length && this.less(left, best)) {
                best = left;
            }
            if (right < this.items.length && this.less(right, best)) {
                best = right;
            }
            if (best === at) {
                break;
            }
            this.swap(at, best);
            at = best;
        }
        return top;
    }
}

// Events between turns of the real event loop. An event's work only ever awaits microtasks, so a run that never handed
// the loop a turn would hold it for the whole run: a test runner's timeout is a timer and could not end a run past it.
// A thousand events are a tenth of a second or so; the turn costs microseconds and changes nothing in the run.
const YIELD_EVERY = 1000;

export class World<P> {
    public now: number;
    private seq = 0;
    private readonly queue = new Queue();
    private readonly actors = new Map<string, Actor<P>>();
    public delivered = 0;
    public dropped = 0;

    public constructor(
        public readonly random: Random,
        public readonly faults: Faults,
        start: number,
    ) {
        this.now = start;
    }

    public add(actor: Actor<P>): void {
        this.actors.set(actor.id, actor);
    }

    public at(time: number, run: () => Promise<void> | void): void {
        this.queue.push({ at: Math.max(time, this.now), seq: this.seq++, run });
    }

    public crashed(party: string, time = this.now): boolean {
        return this.faults.crashes.some((crash) => crash.party === party && crash.from <= time && time < crash.to);
    }

    // The first moment from now the party is up.
    public upAt(party: string): number {
        let time = this.now;
        for (let crash = this.downAt(party, time); crash !== undefined; crash = this.downAt(party, time)) {
            time = crash.to;
        }
        return time;
    }

    private downAt(party: string, time: number): Crash | undefined {
        return this.faults.crashes.find((crash) => crash.party === party && crash.from <= time && time < crash.to);
    }

    // Runs `run` after `ms`, or as soon as the party is up again: a crashed host's timers fire when it restarts.
    public after(party: string, ms: number, run: () => Promise<void> | void): void {
        const fire = async (): Promise<void> => {
            if (this.crashed(party)) {
                this.at(this.upAt(party), fire);
                return;
            }
            await run();
        };
        this.at(this.now + Math.max(ms, 0), fire);
    }

    private cut(from: string, to: string, time: number): boolean {
        return this.faults.partitions.some((partition) => {
            if (time < partition.from || time >= partition.to) {
                return false;
            }
            const a = partition.groups.findIndex((group) => group.includes(from));
            const b = partition.groups.findIndex((group) => group.includes(to));
            return a >= 0 && b >= 0 && a !== b;
        });
    }

    private delay(): number {
        if (this.now >= this.faults.gst) {
            return 1 + this.random.next() * this.faults.calmMax;
        }
        const base = this.faults.delayMin + this.random.next() * (this.faults.delayMax - this.faults.delayMin);
        return this.random.chance(this.faults.spikeRate) ? base + this.random.next() * this.faults.spikeMax : base;
    }

    // Sends a message: lost to a crashed sender, a partition or a drop before GST; otherwise it arrives after a delay,
    // unless the recipient is down then.
    public send(from: string, to: string, payload: P): void {
        const actor = this.actors.get(to);
        if (
            actor === undefined ||
            this.crashed(from) ||
            this.cut(from, to, this.now) ||
            (this.now < this.faults.gst && from !== to && this.random.chance(this.faults.dropRate))
        ) {
            this.dropped += 1;
            return;
        }
        const arrives = this.now + (from === to ? 0 : this.delay());
        this.at(arrives, async () => {
            if (this.crashed(to)) {
                this.dropped += 1;
                return;
            }
            this.delivered += 1;
            await actor.receive(from, payload);
        });
    }

    // Runs events in order until `until` (sim time), `done()` holds, or `maxEvents` ran.
    public async run(until: number, done: () => boolean, maxEvents: number): Promise<number> {
        let events = 0;
        while (this.queue.size > 0 && events < maxEvents && !done()) {
            const event = this.queue.pop();
            if (event === undefined || event.at > until) {
                break;
            }
            this.now = event.at;
            events += 1;
            await event.run();
            if (events % YIELD_EVERY === 0) {
                await new Promise<void>((resolve) => setImmediate(resolve));
            }
        }
        return events;
    }
}
