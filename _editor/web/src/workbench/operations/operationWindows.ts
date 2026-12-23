import type { WindowRole } from "../../lib/windows/windowRole";
import { type LedgerTalk, type OperationLedger, type SharedRun, within } from "./operationLedger";

// ONE RUN, SEEN FROM EVERY WINDOW. The editor is often open in more than one window: a panel popped out beside the main
// one, a second tab. Each has a ledger of its own, and a run lived only in the window whose task runs it, so a reply sent
// from a popped-out Browsers window was nowhere in the main one, whose Reply was live again the moment the panel docked
// back. So each window tells the others, over one BroadcastChannel, what its own runs are doing (`run`), which scopes
// its views watch (`watching`), and which outcomes have been seen or put away. Every window then shows every run, and a
// start in any of them meets the run going wherever it runs, and does what its busy mode says.
//
// A run still has one writer, its owner: other windows only replace their copy as it speaks. When a window goes (its
// goodbye on pagehide, or, where Web Locks exist, the moment its realm is gone, closed or crashed alike) its running runs
// pass to one main window, which asks each family that can find its work again (operationKeys.ts `reattach`) whether it
// still goes, and follows what does from where the closed window left it. A run nothing can follow goes with its window:
// its task was a promise in that window, and nothing else can know how it ends.
//
// Two windows starting one key in the same moment, before either has heard the other, both run: a note takes a task to
// arrive. Work that must never run twice is refused by the sandbox too, as a push is.

export type LedgerNote =
    | { readonly kind: `hello`; readonly from: string; readonly role: WindowRole }
    // A window's own runs and watched scopes: the answer to a hello (`to`), or said to all on coming back.
    | {
          readonly kind: `state`;
          readonly from: string;
          readonly to: string | undefined;
          readonly role: WindowRole;
          readonly runs: readonly SharedRun[];
          readonly watching: readonly string[];
      }
    | { readonly kind: `run`; readonly from: string; readonly run: SharedRun }
    | { readonly kind: `watching`; readonly from: string; readonly scopes: readonly string[] }
    | { readonly kind: `seen` | `away` | `gone`; readonly from: string; readonly address: string; readonly id: string }
    | { readonly kind: `bye`; readonly from: string };

/** How notes leave and arrive: a BroadcastChannel in the app, a shared bus in tests. */
export interface LedgerChannel {
    readonly post: (note: LedgerNote) => void;
    readonly listen: (heard: (note: LedgerNote) => void) => void;
}

export interface WindowsOptions {
    readonly role: WindowRole;
    readonly channel: LedgerChannel;
    /** Where a window that dies without a word is noticed (Web Locks); absent, only its goodbye is heard. */
    readonly locks?: LockManager | undefined;
}

// How long a running run's reports gather before they are told: a build printing a hundred lines a second is one note
// a beat, not a hundred, each carrying every line kept. A start and an end are told at once.
const SHARE_MS = 200;

interface Peer {
    role: WindowRole | undefined;
    scopes: readonly string[];
    /** Stops waiting on its lock, once it has gone by some other way. */
    readonly stop: AbortController;
}

const lockName = (window: string): string => `intentic.operations.${window}`;

// A run as it can travel: what a task answered may hold something no window can be sent (a live object, a function),
// in which case the others are told the run without it.
const bare = (run: SharedRun): SharedRun => ({ ...run, value: undefined, progress: undefined, failure: undefined });

// Whether a note can be posted at all: what a channel sends is a structured clone.
const travels = (sent: unknown): boolean => {
    try {
        structuredClone(sent);
        return true;
    } catch {
        // allow(silent-catch): the answer is the finding; what cannot travel is told without it, and said by its caller
        return false;
    }
};

/** One window's side of the conversation between the editor's windows about their runs. */
export class LedgerWindowLink {
    private readonly peers = new Map<string, Peer>();
    private readonly pending = new Map<string, SharedRun>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly ledger: OperationLedger,
        private readonly options: WindowsOptions,
    ) {
        const talk: LedgerTalk = {
            ran: (run, urgent) => this.share(run, urgent),
            seen: (address, id) => this.say({ kind: `seen`, from: this.self, address, id }),
            away: (address, id) => this.say({ kind: `away`, from: this.self, address, id }),
            gone: (address, id) => this.say({ kind: `gone`, from: this.self, address, id }),
            watching: (scopes) => this.say({ kind: `watching`, from: this.self, scopes }),
        };
        ledger.tellWindows(talk, (address) => [...this.peers.values()].some((peer) => peer.scopes.some((scope) => within(scope, address))));
        options.channel.listen((note) => this.receive(note));
        this.arrive();
    }

    /** Says this window is going: what it runs passes to a main window to follow. */
    leave(): void {
        this.flush();
        this.options.channel.post({ kind: `bye`, from: this.self });
    }

    /** Says this window is here again (back from the back-forward cache, which the others heard as leaving). */
    rejoin(): void {
        this.options.channel.post({ kind: `hello`, from: this.self, role: this.options.role });
        if (this.peers.size > 0) {
            this.greet(undefined);
        }
    }

    /** Handles one incoming note; public so a suite can drive a window directly. */
    receive(note: LedgerNote): void {
        if (note.from === this.self) {
            return;
        }
        if (note.kind === `bye`) {
            this.part(note.from);
            return;
        }
        const known = this.peers.has(note.from);
        const peer = this.meet(note.from);
        switch (note.kind) {
            case `hello`:
                peer.role = note.role;
                // A window met just now was told everything as it was met; one heard again is back from the cache.
                if (known) {
                    this.greet(note.from);
                }
                return;
            case `state`:
                if (note.to === undefined || note.to === this.self) {
                    peer.role = note.role;
                    peer.scopes = note.watching;
                    note.runs.forEach((run) => this.ledger.heard(run));
                }
                return;
            case `run`:
                this.ledger.heard(note.run);
                return;
            case `watching`:
                peer.scopes = note.scopes;
                return;
            case `seen`:
                this.ledger.seenElsewhere(note.address, note.id);
                return;
            default:
                this.ledger.putAway(note.address, note.id, note.kind === `gone`);
        }
    }

    private get self(): string {
        return this.ledger.window;
    }

    // Holds its own lock first where there are locks, so a window that hears it can wait on that lock for its end.
    private arrive(): void {
        const hello = (): void => this.options.channel.post({ kind: `hello`, from: this.self, role: this.options.role });
        const { locks } = this.options;
        if (locks === undefined) {
            hello();
            return;
        }
        locks
            .request(lockName(this.self), () => {
                hello();
                // Held for as long as this window lives: the browser lets go of it with the realm.
                return new Promise<void>(() => undefined);
            })
            .catch((cause: Error) => {
                console.warn(`operations: no lock for this window, so the others hear only its goodbye`, cause);
                hello();
            });
    }

    private meet(window: string): Peer {
        const known = this.peers.get(window);
        if (known !== undefined) {
            return known;
        }
        const peer: Peer = { role: undefined, scopes: [], stop: new AbortController() };
        this.peers.set(window, peer);
        // Everything this window holds, which it told nobody while nobody was there: its runs and what its views watch.
        this.greet(window);
        // Granted only once that window's realm is gone, which is the moment it went, however it went.
        this.options.locks?.request(lockName(window), { signal: peer.stop.signal }, () => this.part(window)).catch((cause: Error) => {
            if (cause.name !== `AbortError`) {
                console.warn(`operations: could not wait on another window's lock`, cause);
            }
        });
        return peer;
    }

    private part(window: string): void {
        const peer = this.peers.get(window);
        if (peer === undefined) {
            return;
        }
        peer.stop.abort();
        this.peers.delete(window);
        this.ledger.left(window, this.adopter());
    }

    // The window that takes a closed one's runs: the main window whose id sorts first, this one included, so every window
    // names the same one. None while only popped-out panels remain: they come and go with the main window.
    private adopter(): string | undefined {
        const mains = [...this.peers].filter(([, peer]) => peer.role === `main`).map(([window]) => window);
        if (this.options.role === `main`) {
            mains.push(this.self);
        }
        return mains.toSorted()[0];
    }

    // Tells `to`, or every window, all this one holds. One run no window can be sent does not keep the rest from being told.
    private greet(to: string | undefined): void {
        const state = (runs: readonly SharedRun[]): LedgerNote => ({ kind: `state`, from: this.self, to, role: this.options.role, runs, watching: this.ledger.scopes() });
        const runs = this.ledger.own();
        try {
            this.options.channel.post(state(runs));
        } catch (cause) {
            console.warn(`operations: some of this window's answers cannot be sent to another window, so it is told without them`, cause);
            this.options.channel.post(state(runs.map((run) => (travels(run) ? run : bare(run)))));
        }
    }

    // Told only while another window is there to hear it; one that arrives later is answered with everything at once.
    private say(note: LedgerNote): void {
        if (this.peers.size > 0) {
            this.options.channel.post(note);
        }
    }

    private share(run: SharedRun, urgent: boolean): void {
        if (this.peers.size === 0) {
            return;
        }
        this.pending.set(run.address, run);
        if (urgent) {
            this.flush();
        } else {
            this.timer ??= setTimeout(() => this.flush(), SHARE_MS);
        }
    }

    private flush(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        for (const run of this.pending.values()) {
            this.send(run);
        }
        this.pending.clear();
    }

    private send(run: SharedRun): void {
        try {
            this.options.channel.post({ kind: `run`, from: this.self, run });
        } catch (cause) {
            console.warn(`operations: ${run.key}'s answer cannot be sent to another window, so it is told without it`, cause);
            this.options.channel.post({ kind: `run`, from: this.self, run: bare(run) });
        }
    }
}

/** Links this window's ledger to the editor's other windows on this origin, for as long as the page lives. */
export const shareLedgerAcrossWindows = (ledger: OperationLedger, role: WindowRole): LedgerWindowLink | undefined => {
    if (globalThis.BroadcastChannel === undefined || globalThis.window === undefined) {
        return undefined;
    }
    const bus = new BroadcastChannel(`intentic.operations`);
    const link = new LedgerWindowLink(ledger, {
        role,
        locks: globalThis.navigator?.locks,
        channel: {
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
            post: (note) => bus.postMessage(note),
            listen: (heard) => bus.addEventListener(`message`, (event: MessageEvent<LedgerNote>) => heard(event.data)),
        },
    });
    window.addEventListener(`pagehide`, () => link.leave());
    window.addEventListener(`pageshow`, (event) => {
        if (event.persisted) {
            link.rejoin();
        }
    });
    return link;
};
