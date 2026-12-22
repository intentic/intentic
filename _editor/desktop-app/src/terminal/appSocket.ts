import { errorMessage } from "@intentic/base/errors";

// A TERMINAL'S SOCKET OVER THE APP'S OWN COMMANDS: reads as a WebSocket to the editor's terminal (its `SocketLike`), and is
// one attach whose bytes arrive on a channel, and what is typed sent back a batch at a time, the next only once the one
// before was taken, so keys never arrive out of order. How much has arrived is said as it does, which is what lets the app
// hold back a program that prints faster than the page can draw (terminals.rs `AHEAD`).

export interface AppSocketEnds {
    /** Starts drawing; the answer is the viewer this page speaks as. */
    readonly attach: (heard: (message: unknown) => void) => Promise<number>;
    readonly say: (viewer: number, said: readonly unknown[]) => Promise<unknown>;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

const LEAVE = { type: `leave` } as const;

/** Bytes that arrive before the app is told again how many have. */
const SAY_EVERY = 128 * 1024;

const typeOf = (message: unknown): unknown => (typeof message === `object` && message !== null && `type` in message ? message.type : undefined);

export class AppSocket extends EventTarget {
    binaryType: BinaryType = `arraybuffer`;
    #state: number = CONNECTING;
    #viewer: number | undefined;
    // Heard before the attach was answered: kept for whoever listens once it opens.
    readonly #early: unknown[] = [];
    readonly #waiting: unknown[] = [];
    #saying = false;
    #arrived = 0;
    #told = 0;
    readonly #ends: AppSocketEnds;
    readonly #left = (): void => this.close();

    constructor(ends: AppSocketEnds) {
        super();
        this.#ends = ends;
        // A page reloading or going lets its terminals go; the app would otherwise draw on for it till it noticed.
        globalThis.addEventListener(`pagehide`, this.#left);
        void this.#attach();
    }

    get readyState(): number {
        return this.#state;
    }

    send(data: string): void {
        if (this.#state === OPEN) {
            this.#say(JSON.parse(data));
        }
    }

    close(): void {
        if (this.#state === CLOSED) {
            return;
        }
        this.#say(LEAVE);
        this.#end(1000, ``);
    }

    async #attach(): Promise<void> {
        try {
            this.#viewer = await this.#ends.attach((message) => this.#hear(message));
        } catch (error) {
            this.#end(1011, errorMessage(error));
            return;
        }
        if (this.#state === CLOSED) {
            void this.#flush();
            return;
        }
        this.#state = OPEN;
        this.dispatchEvent(new Event(`open`));
        for (const message of this.#early.splice(0)) {
            this.#hear(message);
        }
        void this.#flush();
    }

    #hear(message: unknown): void {
        if (this.#state === CONNECTING) {
            this.#early.push(message);
            return;
        }
        if (this.#state === CLOSED) {
            return;
        }
        if (message instanceof ArrayBuffer) {
            this.dispatchEvent(new MessageEvent(`message`, { data: message }));
            this.#arrived += message.byteLength;
            if (this.#arrived - this.#told >= SAY_EVERY) {
                this.#told = this.#arrived;
                this.#say({ type: `drawn`, bytes: this.#arrived });
            }
            return;
        }
        if (typeOf(message) === `closed`) {
            this.#end(1001, ``);
            return;
        }
        this.dispatchEvent(new MessageEvent(`message`, { data: JSON.stringify(message) }));
        if (typeOf(message) === `exit`) {
            this.#end(1000, ``);
        }
    }

    #end(code: number, reason: string): void {
        if (this.#state === CLOSED) {
            return;
        }
        this.#state = CLOSED;
        globalThis.removeEventListener(`pagehide`, this.#left);
        this.dispatchEvent(new CloseEvent(`close`, { code, reason }));
    }

    #say(message: unknown): void {
        this.#waiting.push(message);
        void this.#flush();
    }

    async #flush(): Promise<void> {
        if (this.#saying || this.#viewer === undefined) {
            return;
        }
        this.#saying = true;
        while (this.#waiting.length > 0) {
            try {
                await this.#ends.say(this.#viewer, this.#waiting.splice(0));
            } catch (error) {
                console.warn(`terminal: the app did not take what was typed`, error);
            }
        }
        this.#saying = false;
    }
}
