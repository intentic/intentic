import { t } from "../../i18n/index.js";
import { tabHandOff } from "./heldTab.js";
import { shownAddress } from "./shownAddress.js";

// Preview hostnames may not resolve yet when minted, and both an iframe and a raw tab fail silently if used too
// early. This polls a reserved, CORS-open endpoint (`/__intentic/preview-probe`) rather than plain-fetching the
// page, since a cross-origin `no-cors` request can't tell a real answer from an edge error page.

// Proxy's reserved path (daemon: PREVIEW_PROBE_PATH), duplicated since the kit takes no daemon dependency.
const PROBE_PATH = "/__intentic/preview-probe";

// Fixed, not per-caller: resolve time is a property of the preview fabric, not of the button waiting on it.
const PROBE_INTERVAL_MS = 3000;
const PROBE_SLOW_AFTER_MS = 30_000;
// Generous enough for first-start propagation, bounded so a dead name isn't polled forever.
const PROBE_GIVE_UP_MS = 180_000;
// One attempt's ceiling; well over a tunnel round trip, well under the poll interval's patience.
const PROBE_ATTEMPT_TIMEOUT_MS = 8000;

// What the address resolves to; only `serving` is framed, the rest are screens to show instead.
export type PreviewState = "serving" | "starting" | "several" | "stopped" | "unforwarded";

export interface PreviewServer {
    readonly port: number;
    // Which package inside the repo bound it (`_editor/web`), absent when the process sits at the repo root.
    readonly dir?: string;
}

// Outcome of a probe:
// - reached: the hostname is this sandbox's preview proxy; `state` says what it serves.
// - unreachable: nothing answered as a preview before the deadline; distinct from `reached` with a stopped state.
// - abandoned: the caller stopped wanting it (tab closed, unmounted, superseded).
export type PreviewProbe =
    | { readonly outcome: "reached"; readonly state: PreviewState; readonly servers: readonly PreviewServer[] }
    | { readonly outcome: "unreachable" }
    | { readonly outcome: "abandoned" };

export interface ProbeOptions {
    // Called after each failed attempt with elapsed time; use `slow` rather than inventing a threshold.
    readonly onWaiting?: (elapsedMs: number, slow: boolean) => void;
    /* Checked before every attempt and after every response. Returning false ends the probe as `abandoned`. */
    readonly stillWanted?: () => boolean;
}

interface ProbeBody {
    readonly proxy?: unknown;
    readonly state?: unknown;
    readonly servers?: unknown;
}

const STATES: readonly PreviewState[] = ["serving", "starting", "several", "stopped", "unforwarded"];

// One probe attempt; `undefined` for anything that isn't this proxy (rejected fetch, non-200, a body that isn't
// its shape). Never throws.
const askOnce = async (url: string): Promise<{ state: PreviewState; servers: readonly PreviewServer[] } | undefined> => {
    try {
        // Bounded: a lane that accepts the connection and then sits on it (a proxy with nothing behind it) is a miss.
        const response = await fetch(new URL(PROBE_PATH, url).toString(), { cache: "no-store", signal: AbortSignal.timeout(PROBE_ATTEMPT_TIMEOUT_MS) });
        if (!response.ok) {
            return undefined;
        }
        const body = (await response.json()) as ProbeBody;
        const state = STATES.find((known) => known === body.state);
        if (body.proxy !== "intentic-preview" || state === undefined) {
            return undefined;
        }
        const servers = Array.isArray(body.servers)
            ? body.servers.flatMap((server: unknown) => {
                  const entry = server as { port?: unknown; dir?: unknown };
                  return typeof entry.port === "number" ? [{ port: entry.port, ...(typeof entry.dir === "string" ? { dir: entry.dir } : {}) }] : [];
              })
            : [];
        return { state, servers };
    } catch {
        return undefined;
    }
};

// One attempt, for an address that either answers now or never will (a loopback name resolves instantly, and a lane
// that serves no previews will not start to). Never throws.
export const probePreviewOnce = async (url: string): Promise<PreviewProbe> => {
    const answer = await askOnce(url);
    return answer === undefined ? { outcome: "unreachable" } : { outcome: "reached", state: answer.state, servers: answer.servers };
};

// Polls `url` until its preview proxy answers. Never throws: every outcome is a thing to show, not an error to
// handle.
export const probePreview = async (url: string, options: ProbeOptions = {}): Promise<PreviewProbe> => {
    const { onWaiting, stillWanted } = options;
    const startedAt = Date.now();
    // allow(product-polling): a fresh preview address waits on the edge's DNS and proxy, which push nothing; bounded, and ended once nobody wants it (stillWanted)
    for (;;) {
        if (stillWanted?.() === false) {
            return { outcome: "abandoned" };
        }
        const answer = await askOnce(url);
        if (stillWanted?.() === false) {
            return { outcome: "abandoned" };
        }
        if (answer !== undefined) {
            return { outcome: "reached", state: answer.state, servers: answer.servers };
        }
        const elapsed = Date.now() - startedAt;
        if (elapsed > PROBE_GIVE_UP_MS) {
            return { outcome: "unreachable" };
        }
        onWaiting?.(elapsed, elapsed > PROBE_SLOW_AFTER_MS);
        await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
};

export interface ForwardedPortTab {
    readonly port: number;
    // Carried across from a link that named a path on localhost, so Ctrl+clicking one lands where it pointed.
    readonly path?: string;
    // Caller's route to POST /ports/forward; returns undefined when the sandbox has no public hostname.
    readonly forward: (port: number) => Promise<string | undefined>;
    // Caller's route to GET /ports: the address the daemon lists for this port once it is forwarded, else undefined.
    // Asked only after `forward` failed (forwardOrListed).
    readonly listed?: (port: number) => Promise<string | undefined>;
    // Another place to show the error. A held tab shows it too; where none is held (heldTab.ts) this is the only one.
    readonly onError?: (message: string) => void;
    // Whether the reader is still where they pressed, for the wait where no tab is held: gone, nothing opens after them.
    readonly stillWanted?: () => boolean;
}

// A forward the daemon carried out can still fail here: its answer lost on the way back while the port is forwarded, so
// the Ports view shows it ready and its link opens. A failed forward is checked against the daemon's list first, and a
// call that got no answer at all is sent once more, since asking twice is harmless (the contract's `forward`). A
// refusal (nothing listening, a DevTools port) is the daemon's last word and is reported as it came. "No answer at all"
// is fetch's own TypeError (a dropped connection, a blocked request), whose bare "Failed to fetch" tells a reader
// nothing, so the tab words it itself (openForwardedPort).
const forwardOrListed = async (
    port: number,
    forward: ForwardedPortTab["forward"],
    listed: ForwardedPortTab["listed"],
): Promise<string | undefined> => {
    try {
        return await forward(port);
    } catch (error) {
        // allow(silent-catch): a list that cannot be read is no evidence the forward landed; the forward's own failure is what gets reported.
        const known = listed === undefined ? undefined : await listed(port).catch(() => undefined);
        if (known !== undefined) {
            return known;
        }
        if (!(error instanceof TypeError)) {
            throw error;
        }
        return await forward(port);
    }
};

// Forwards a port, opening a tab synchronously within the click's user activation (a later open would hit a
// popup blocker). `opener` is severed by hand, not via `noopener`, which would leave no handle to navigate. Where a tab
// cannot be held (heldTab.ts) none is opened, and the address is handed over once it serves. Settles once the reader is on
// their way or has been told why not: with no tab to narrate the wait, the press itself says it.
export const openForwardedPort = async ({ port, path = "", forward, listed, onError, stillWanted }: ForwardedPortTab): Promise<void> => {
    const handOff = tabHandOff();
    const tab = handOff === undefined ? window.open("", "_blank") : null;
    if (tab !== null) {
        tab.opener = null;
    }
    // The tab, if still open; a closed or blocked tab means nothing left to narrate to.
    const live = (): Window | undefined => (tab !== null && !tab.closed ? tab : undefined);
    // Still worth carrying on: a held tab while it is open, a hand-off while the press's own screen says so.
    const wanted = (): boolean => (handOff === undefined ? live() !== undefined : stillWanted?.() !== false);
    const show = (text: string): void => {
        const showing = live();
        if (showing !== undefined) {
            showing.document.body.textContent = text;
        }
    };
    const fail = (message: string): void => {
        show(message);
        onError?.(message);
    };
    const arrive = (url: string): void => {
        if (handOff !== undefined) {
            handOff(url);
            return;
        }
        const arrived = live();
        if (arrived !== undefined) {
            arrived.location.href = url;
        }
    };
    show(t(`ui.portPreview.forwarding`, { port }));
    try {
        const previewUrl = await forwardOrListed(port, forward, listed);
        if (previewUrl === undefined) {
            fail(t(`ui.portPreview.noPublicHostname`));
            return;
        }
        show(t(`ui.portPreview.waitingFor`, { url: previewUrl }));
        const probe = await probePreview(previewUrl, { stillWanted: wanted });
        if (probe.outcome === "unreachable") {
            fail(t(`ui.portPreview.unreachable`, { url: previewUrl }));
        } else if (probe.outcome === "reached" && probe.state !== "serving") {
            fail(t(`ui.portPreview.lapsed`, { port }));
        } else if (probe.outcome === "reached") {
            arrive(shownAddress(`${previewUrl}${path}`));
        }
    } catch (error) {
        fail(
            error instanceof TypeError
                ? t(`ui.portPreview.unanswered`, { port })
                : error instanceof Error
                  ? error.message
                  : t(`ui.portPreview.failed`, { port }),
        );
    }
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

// A `localhost` link printed by a process inside the sandbox names the sandbox's own loopback, not the user's
// machine; opening it verbatim is dead. Reads the port and path from such a link, or `undefined` if it isn't one.
export const parseLoopbackLink = (uri: string): { port: number; path: string } | undefined => {
    let url: URL;
    try {
        url = new URL(uri);
    } catch {
        return undefined;
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !LOOPBACK_HOSTS.has(url.hostname)) {
        return undefined;
    }
    const port = url.port !== "" ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    return { port, path: `${url.pathname}${url.search}${url.hash}` };
};
