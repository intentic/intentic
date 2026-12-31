import { createConnection, type Socket } from "node:net";
import type { CdpEventListener, CdpParams, CdpSession, CdpTarget, Reach } from "./cdp.js";
import { BrowserError, BrowserTimeoutError } from "./types.js";

// INTENTIC BROWSER, REACHED FROM THE COMPUTER IT RUNS ON (2026-12-31). On Intentic OS it is the browser there is, and it has
// no debugging port, which any program of the computer could use. It listens on a socket of the person's own instead
// (the desktop app's browser/engine/by_device.rs), a JSON line each way, and answers there what a tab's page is asked in the
// DevTools protocol, as far as it lets an agent: no cookies, no page of Intentic's, nothing in a private window.
//
// These are the person's own tabs, signed in as they are. An agent works in any of them, sends none of them elsewhere (its
// own open beside them), and its scripts run in a world apart from the page's.

// What the browser answers its first line with, raised with a change an older one cannot follow.
const SPEAKS = 1;
const CONNECT_TIMEOUT_MS = 3000;
const CALL_TIMEOUT_MS = 30_000;
// A question to the person is waited on for less than a minute by the browser itself.
const ASK_TIMEOUT_MS = 60_000;

export type PersonAsked = "yes" | "no" | "waiting";

// An action as the browser words it to the person.
export interface AskedDeed {
    readonly kind: "click" | "type";
    readonly what: string;
    readonly text?: string;
    readonly submit?: true;
}

export interface IntenticTab {
    readonly id: string;
    readonly url: string;
    // The site as the person allows it; null for a page no agent works on.
    readonly site: string | null;
    // Whether it is in front on its monitor.
    readonly front: boolean;
}

interface Placed {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface IntenticShell {
    readonly width: number;
    readonly height: number;
    readonly elements: readonly (Placed & {
        readonly id: string;
        readonly role: string;
        readonly name: string;
        readonly value?: string;
        readonly enabled: boolean;
        readonly focused: boolean;
        readonly actions: readonly ("invoke" | "set_value" | "toggle" | "expand" | "collapse" | "select" | "focus")[];
    })[];
    readonly pages: readonly (Placed & { readonly tab: number; readonly title?: string | null })[];
}

export interface IntenticBrowser extends Reach {
    // How the person lets a tab's site be worked on where they said so: "read" is all they allow there.
    readonly allowed: (tab: string) => Promise<{ readonly tab: IntenticTab; readonly mode: "read" | "act" | undefined } | undefined>;
    // Brings a tab in front on its monitor: out of sight a page draws nothing, so a menu that comes up with the next frame, or
    // the pointer moving over it, waits for ever.
    readonly front: (tab: string) => Promise<void>;
    // Asks the person, in the browser, whether an agent of `by` may do `deed` in the tab, this once.
    readonly ask: (tab: string, by: { readonly url: string; readonly name?: string }, deed: AskedDeed) => Promise<PersonAsked>;
    // What can be pressed in the browser's own page of the window with this title, and where the web's pages stand in it, in
    // that page's CSS pixels.
    readonly shell: (title: string) => Promise<IntenticShell>;
    // One call of an agent's, for the list the person reads.
    readonly did: (act: { readonly by: string; readonly tool: string; readonly what?: string; readonly site?: string; readonly ok: boolean }) => Promise<void>;
    readonly close: () => void;
}

// What `look` answers, as far as it is read here.
interface Look {
    readonly sites: Readonly<Record<string, "read" | "act">>;
    readonly tabs: readonly {
        readonly id: number;
        readonly url: string;
        readonly site: string | null;
        readonly title?: string | null;
        readonly agent: boolean;
        readonly front?: boolean;
    }[];
}

interface Said {
    readonly ready?: boolean;
    readonly speaks?: number;
    readonly id?: number;
    readonly is?: unknown;
    readonly error?: string;
    readonly tab?: number;
    readonly gone?: boolean;
    readonly method?: string;
    readonly params?: CdpParams;
}

interface Waits {
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

interface Hears {
    readonly onEvent: CdpEventListener;
    readonly closed: () => void;
}

type Asked = Readonly<Record<string, unknown>>;

// One connection to the browser, for as long as both ends hold it.
class Line {
    readonly #socket: Socket;
    readonly #waits = new Map<number, Waits>();
    readonly #hears = new Map<number, Hears>();
    #next = 1;
    // What came of a line that has not ended: a picture's is a megabyte, in many pieces.
    #piece: string[] = [];
    #ready: ((error?: Error) => void) | undefined;
    ended = false;

    private constructor(path: string) {
        this.#socket = createConnection(path);
        this.#socket.on("error", () => undefined);
        this.#socket.on("close", () => this.#end());
        this.#socket.setEncoding("utf8");
        this.#socket.on("data", (text) => this.#read(String(text)));
        // The agent does not stay up for a browser nobody drives.
        this.#socket.unref();
    }

    static async open(path: string): Promise<Line> {
        const line = new Line(path);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => line.#ready?.(new BrowserError("Intentic Browser on this computer did not answer in time.")), CONNECT_TIMEOUT_MS);
            line.#ready = (error) => {
                clearTimeout(timer);
                line.#ready = undefined;
                if (error === undefined) {
                    resolve();
                } else {
                    line.close();
                    reject(error);
                }
            };
        });
        return line;
    }

    #end(): void {
        this.ended = true;
        this.#ready?.(
            new BrowserError(
                "Intentic Browser on this computer is not reachable for these tools.",
                "It starts with the desktop: either nobody is signed in there, or its version is older than this device's agent.",
            ),
        );
        for (const [, waits] of this.#waits) {
            clearTimeout(waits.timer);
            waits.reject(new BrowserError("Intentic Browser on this computer closed before it answered."));
        }
        this.#waits.clear();
        for (const [, hears] of this.#hears) {
            hears.closed();
        }
        this.#hears.clear();
    }

    #read(text: string): void {
        const [first = "", ...rest] = text.split("\n");
        this.#piece.push(first);
        for (const next of rest) {
            const line = this.#piece.join("");
            this.#piece = [next];
            // SAFETY: the browser's own lines, every field read as optional.
            this.#heard(JSON.parse(line) as Said);
        }
    }

    #heard(said: Said): void {
        if (said.ready === true) {
            this.#ready?.(said.speaks === SPEAKS ? undefined : new BrowserError("Intentic Browser on this computer is of another version than this device's agent.", "Update both and try again."));
            return;
        }
        if (said.tab !== undefined) {
            const hears = this.#hears.get(said.tab);
            if (said.gone === true) {
                this.#hears.delete(said.tab);
                hears?.closed();
            } else if (said.method !== undefined) {
                hears?.onEvent(said.method, said.params ?? {});
            }
            return;
        }
        const waits = said.id === undefined ? undefined : this.#waits.get(said.id);
        if (said.id === undefined || waits === undefined) {
            return;
        }
        this.#waits.delete(said.id);
        clearTimeout(waits.timer);
        if (said.error === undefined) {
            waits.resolve(said.is);
        } else {
            waits.reject(new BrowserError(said.error));
        }
    }

    async ask<T>(asked: Asked, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
        return await new Promise<T>((resolve, reject) => {
            const id = this.#next++;
            const timer = setTimeout(() => {
                this.#waits.delete(id);
                const what = typeof asked["method"] === "string" ? asked["method"] : String(asked["do"]);
                reject(new BrowserTimeoutError(`The page did not answer "${what}" within ${Math.round(timeoutMs / 1000)}s.`));
            }, timeoutMs);
            // SAFETY: each verb answers the shape its caller names.
            this.#waits.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
            this.#socket.write(`${JSON.stringify({ id, ...asked })}\n`);
        });
    }

    hear(tab: number, hears: Hears): void {
        this.#hears.set(tab, hears);
    }

    leave(tab: number, hears: Hears): void {
        if (this.#hears.get(tab) === hears) {
            this.#hears.delete(tab);
        }
    }

    close(): void {
        this.#socket.destroy();
    }
}

const sessionOf = (line: Line, tab: number, hears: Hears): CdpSession => {
    const close = (): void => {
        line.leave(tab, hears);
        // a browser that went away hears nothing any more by itself
        line.ask({ do: "leave", tab }).catch(() => undefined);
    };
    const through = (own: boolean) => {
        return async <T>(method: string, params: CdpParams = {}, timeoutMs?: number): Promise<T> =>
            method === "Page.bringToFront"
                ? await line.ask<T>({ do: "front", tab })
                : await line.ask<T>({ do: "call", tab, method, params, ...(own ? { own } : {}) }, timeoutMs);
    };
    return { send: through(false), close, among: { send: through(true), close } };
};

export const intenticBrowser = (socket: string): IntenticBrowser => {
    let held: Promise<Line> | undefined;
    const line = async (): Promise<Line> => {
        const now = held;
        // one that could not be reached is tried again
        const open = await now?.catch(() => undefined);
        if (open !== undefined && !open.ended) {
            return open;
        }
        // Another call may have connected meanwhile.
        const next = held === undefined || held === now ? Line.open(socket) : held;
        held = next;
        return await next;
    };
    const look = async (): Promise<Look> => await (await line()).ask<Look>({ do: "look" });
    return {
        targets: async () => {
            const { tabs } = await look();
            const targets = tabs.map(({ id, title, url, agent }): CdpTarget => ({ id: String(id), title: title ?? "", url, type: "page", theirs: !agent }));
            const front = new Set(tabs.filter((tab) => tab.front === true && tab.site !== null).map((tab) => String(tab.id)));
            return [...targets.filter((target) => front.has(target.id)), ...targets.filter((target) => !front.has(target.id))];
        },
        open: async (url) => (url === undefined ? undefined : String((await (await line()).ask<{ readonly tab: number }>({ do: "open", url })).tab)),
        attach: async ({ id }, onEvent, closed) => {
            const at = await line();
            const tab = Number(id);
            const hears = { onEvent, closed };
            at.hear(tab, hears);
            try {
                const { dialog } = await at.ask<{ readonly dialog: CdpParams | null }>({ do: "hear", tab });
                if (dialog !== null) {
                    onEvent("Page.javascriptDialogOpening", dialog);
                }
            } catch (error) {
                at.leave(tab, hears);
                throw error;
            }
            return sessionOf(at, tab, hears);
        },
        allowed: async (id) => {
            const { sites, tabs } = await look();
            const tab = tabs.find((open) => String(open.id) === id);
            return tab === undefined ? undefined : { tab: { id, url: tab.url, site: tab.site, front: tab.front === true }, mode: tab.site === null ? undefined : sites[tab.site] };
        },
        front: async (tab) => {
            await (await line()).ask({ do: "front", tab: Number(tab) });
        },
        ask: async (tab, by, deed) => (await (await line()).ask<{ readonly answer: PersonAsked }>({ do: "ask", tab: Number(tab), by, deed }, ASK_TIMEOUT_MS)).answer,
        shell: async (title) => await (await line()).ask<IntenticShell>({ do: "shell", title }),
        did: async (act) => {
            await (await line()).ask({ do: "did", ...act });
        },
        close: () => {
            held?.then((open) => open.close()).catch(() => undefined);
            held = undefined;
        },
    };
};
