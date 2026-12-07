import { anySignal, createBackoff, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Log } from "@intentic/local-agent";
import { HOST_HEARTBEAT_MS, hostConnectUrl } from "@intentic/sandbox-contract/protocol/doors/host-protocol";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { dialPeer, PEER_LINK_BACKOFF, peerLinkSilenceMs, type PeerLink } from "@intentic/sandbox-contract/peer-dial";
import { RPCHandler } from "@orpc/server/websocket";
import { type DaemonBase, resolveDaemonBase } from "../daemon-base.js";
import { pairingSlugs } from "../sync/config.js";
import { answeredGone, GONE_RECHECK_MS, GONE_RETIRE_MS } from "../sync/gone.js";
import { asleepUnder, onSleepersChange, sleepersHere } from "./sandbox-rounds/sleep.js";
import { type HostLink, type LinkReading, rememberScopes, removeLinks, updateDeviceConfig } from "./config.js";
import { type Indicator, machineIndicator } from "./indicator.js";
import { createHostRouter } from "./router.js";

// This device's one instance of sandbox-contract's peer-dial (the socket, handler-before-hello, backoff, the
// 1008 rule). What's local: WHERE it dials, resolved per attempt (../daemon-base.ts) so a sandbox on this
// machine's own loopback is reached even when its public tunnel is down, and what it serves.

// The two things between this agent and the network, injectable together: where the daemon is, and the socket
// that answer is handed to. Production wires the real resolver and the runtime's own WebSocket.
export interface Dial {
    // `token` is the link token the hello is about to carry: a loopback daemon is dialled only once it proves it holds
    // that token's digest (../daemon-base.ts).
    readonly resolveBase: (sandboxUrl: string, token: string) => Promise<DaemonBase>;
    readonly socket: (url: string) => WebSocket;
    // Whether the platform's edge says this sandbox no longer exists (`probeEdge`); absent in a test that never asks.
    readonly gone?: (sandboxUrl: string) => Promise<boolean>;
    // Whether this machine's keeper knows the sandbox is asleep (sleep.ts `sleepersHere`); absent in a test that never asks.
    readonly asleep?: (sandboxUrl: string) => boolean;
    // Calls `hear` whenever what the keeper knows sleeps changes (sleep.ts `onSleepersChange`), until the answer is called.
    readonly onAsleepChange?: (hear: () => void) => () => void;
}

/* A LINK TO A SANDBOX ASLEEP ON THIS COMPUTER WAITS FOR IT TO WAKE (2026-12-04). A sleeping sandbox holds no tunnel, so
   every dial met the edge's 502 (`no-tunnel`, the same verdict as a sandbox that is down), and on an Ubuntu laptop whose
   sandbox the keeper had put to sleep at 06:02 the link was still dialling it every minute and a half at 10:25, 193
   attempts later, with a line in the log every ten minutes and "0 of 1 sandbox connected" on the tray. The keeper knows
   which of this side's sandboxes sleep (ic's records), so a link to one of them dials nothing while it sleeps: it says so
   once, and dials the moment the keeper says the sandbox is starting (`retryNow`, from its wake round or its listing)
   or stops listing it asleep (2026-12-07: told by the keeper, `onAsleepChange`, where it was looked for every 5 s). A
   dial every ASLEEP_REDIAL_MS is the backstop for a wake the keeper did not see (it is switched off, or another
   sleeper hides the count dropping), and what that dial's failure would say is not written: the line that the sandbox
   is asleep already said it. */
export const ASLEEP_REDIAL_MS = 15 * 60_000;

// What a link knows of its sandbox sleeping, and the wait it makes for that: since when it has been waiting, and the cut
// a wake makes in the wait.
const sleepWatch = (config: HostLink, dial: Dial, now: () => number, linkLog: Log) => {
    let since: number | undefined;
    // Made for each wait, so a wake told while none is under way cuts nothing later: the keeper had already said by then.
    let woken: AbortController | undefined;
    const asleep = (): boolean => dial.asleep?.(config.sandboxUrl) === true;
    const awake = (): void => {
        if (since !== undefined) {
            since = undefined;
            linkLog("its sandbox is awake again, so this link dials it now.");
        }
    };
    return {
        // Before each dial: no wait for a sandbox that is not asleep; for one that is, until it wakes or the backstop is due.
        whileAsleep: async (signal: AbortSignal): Promise<void> => {
            if (!signal.aborted && asleep()) {
                if (since === undefined) {
                    since = now();
                    linkLog("its sandbox is asleep on this computer, so this link stops dialling it and connects again as soon as it wakes.");
                }
                const cut = new AbortController();
                woken = cut;
                const unhear = dial.onAsleepChange?.(() => {
                    if (!asleep()) {
                        cut.abort();
                    }
                });
                try {
                    // The backstop: a single timer, ended early by the keeper's word or the link's stop.
                    await sleep(ASLEEP_REDIAL_MS, { signal: anySignal(signal, cut.signal) });
                } finally {
                    unhear?.();
                    woken = undefined;
                }
                if (!cut.signal.aborted) {
                    // Dialled while still taken for asleep: its failure says nothing new, and an answer clears `since` (`opened`).
                    return;
                }
            }
            // A link stopped while it waited dials nothing, so it has no waking to say.
            if (!signal.aborted) {
                awake();
            }
        },
        // The keeper says the sandbox is starting: a wait under way ends now, and the dial after it is said. A link not
        // waiting has its ladder cut by peer-dial's own `retryNow`, and finds the keeper's word changed at its next look.
        woke: (): void => {
            woken?.abort();
        },
        // The socket opened, so whatever was believed about its sleep is over; the "connected" line says the rest.
        opened: (): void => {
            since = undefined;
        },
        // Since when the link has been waiting for its sandbox to wake; undefined while it is not.
        asleepSince: (): number | undefined => since,
        // The dial loop's own words about a failed dial, not written while the sandbox is asleep: the one line saying so
        // stands for all of them, and a dial that opens ends the sleep before its "connected" line.
        quiet:
            (log: Log): Log =>
            (message) => {
                if (since === undefined) {
                    log(message);
                }
            },
    };
};

// A machine's link: the dial loop, and whether it is waiting for its sandbox to wake rather than failing to reach it.
export interface DeviceLink extends PeerLink {
    readonly asleepSince: () => number | undefined;
}

// A link as the processes that are not the agent read it (config.ts `LinkReading`): the socket's own state, the
// platform's word that its sandbox is gone as device.json holds it now (the link's connection writes that mark into the
// file, and only the file read this tick has it, not the link the connection was dialled with), and since when the link
// has been waiting for its sandbox to wake.
export const linkReading = (peer: Pick<DeviceLink, "state" | "outage"> & Partial<Pick<DeviceLink, "asleepSince">>, held: HostLink | undefined): LinkReading => {
    const outage = peer.outage();
    // SAFETY: a link device.json holds is a HostLink with, at most, the gone mark its connection wrote beside it.
    const goneSince = (held as MarkedLink | undefined)?.goneSince;
    const state = peer.state();
    // A link that is open is not waiting for anything, whatever was believed a moment ago.
    const asleepSince = state === "open" ? undefined : peer.asleepSince?.();
    let said: LinkReading = { state };
    if (outage !== undefined) {
        said = { ...said, outage };
    }
    if (goneSince !== undefined) {
        said = { ...said, goneSince };
    }
    if (asleepSince !== undefined) {
        said = { ...said, asleepSince };
    }
    return said;
};

/* A LINK TO A SANDBOX THAT NO LONGER EXISTS STOPS DIALLING IT (2026-10-05). The dial loop never gives a link up but on
   1008, which only a sandbox that is up can send; a deleted sandbox answers every dial with the edge's 502, which a
   WebSocket cannot read the headers of, so one PC sat on "disconnected (1002); 51 failed attempts, retrying every 900s"
   for every sandbox it ever linked. After GONE_PROBE_AFTER_ATTEMPTS failed dials in a row, each next attempt first asks
   the sandbox's address with a plain HTTPS GET, which can read the edge's verdict (`x-intentic-edge`). On its final word
   (`unknown-sandbox`) the link stops dialling and is marked gone in device.json; it is asked again every hour, an answer
   brings it back at once, and past the trash window (the week a removed sandbox can still be restored, sync/gone.ts) it
   is forgotten, as a 1008 forgets it. Connecting the sandbox again replaces the link, and the mark with it. */
export const GONE_PROBE_AFTER_ATTEMPTS = 6;

// Bounded like any request the agent makes: the edge answers its own errors at once.
const PROBE_TIMEOUT_MS = 10_000;

/* A LINK'S LONG OUTAGE RESTS A MINUTE, not the dial's quarter of an hour (2026-11-17). That rest was for links to
   sandboxes that no longer exist, which the edge probe above now stops dialling altogether. What is left on the ladder
   past twenty failures (about eight minutes) is a sandbox that still exists and is down for now (restarting, updating,
   asleep, on a computer that is off), and the moment it is back is when its agent wants this machine. With the quarter
   hour, a sandbox back at 19:25 had rog again at once and omen and z440 not until 19:34 and later: each machine's link
   rested on its own clock, and the card read "the device is offline" for whichever had just missed it. A dial is one
   request the edge answers at once, so a minute of rest costs nothing a machine notices. */
export const DEVICE_LONG_OUTAGE_MS = 60_000;

// The edge's word on a sandbox's address, by a plain GET of `/health`: true only for its final verdict. Every other
// answer, a network error included, says nothing.
export const probeEdge = async (sandboxUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> => {
    try {
        return answeredGone(await fetchImpl(`${sandboxUrl.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }));
    } catch {
        // allow(silent-catch): a probe that could not be made is no verdict, which is what it returns
        return false;
    }
};

const realDial: Dial = {
    resolveBase: resolveDaemonBase,
    socket: (url) => new WebSocket(url),
    gone: async (sandboxUrl) => await probeEdge(sandboxUrl),
    asleep: (sandboxUrl) => asleepUnder(pairingSlugs(sandboxUrl)),
    onAsleepChange: (hear) => onSleepersChange(sleepersHere, hear),
};

// A link as device.json may hold it: its enrollment, and since when its sandbox has been said to be gone.
export type MarkedLink = HostLink & { readonly goneSince?: number };

// Where that mark is kept. On the link's own entry, matched by address AND token, so a link connected again (a new
// token, `upsertLink`) never inherits it; every other writer of the file spreads the entry, so the mark survives them.
export interface LinkGoneStore {
    readonly mark: (link: HostLink, since: number | undefined) => Promise<void>;
}

const fileGoneStore: LinkGoneStore = {
    mark: async (link, since) => {
        await updateDeviceConfig((config) => ({
            ...config,
            links: config.links.map((held) => {
                if (held.sandboxUrl !== link.sandboxUrl || held.token !== link.token) {
                    return held;
                }
                // SAFETY: a link this file holds is a HostLink with, at most, the mark this store itself wrote beside it.
                const { goneSince: _was, ...rest } = held as MarkedLink;
                return since === undefined ? rest : { ...rest, goneSince: since };
            }),
        }));
    },
};

// What a link said to be gone does next, given whether the edge still says so now: dial again (it answered), forget it
// (still gone past the trash window), or wait for the next hourly look. Pure, so the window is a rule with a test.
export const goneLinkStep = (goneSince: number, now: number, stillGone: boolean): "dial" | "forget" | "wait" => {
    if (!stillGone) {
        return "dial";
    }
    return now - goneSince >= GONE_RETIRE_MS ? "forget" : "wait";
};

// Whether this attempt asks the edge first: only once the link has failed enough dials in a row that "restarting" has
// stopped being the likely reading.
export const probesFirst = (attempt: number): boolean => attempt > GONE_PROBE_AFTER_ATTEMPTS;

// The links this process has reached over this machine's loopback, by sandbox URL: a daemon that proved itself this
// sandbox's there runs on this machine. Kept for the process's life, since the keeper (sandbox-rounds/keeper.ts) needs it
// most once that address has stopped answering.
const loopbackUrls = new Set<string>();
export const reachedOverLoopback: ReadonlySet<string> = loopbackUrls;

// What a revoked link is dropped with; the resident's next pass then closes nothing more, since the loop already ended.
const forgetLink = async (sandboxUrl: string): Promise<void> => void (await removeLinks(sandboxUrl));

/* WHAT A LINK KNOWS OF ITS SANDBOX BEING GONE (above): the dials that failed since its socket last opened, and since
   when the edge has said so (from device.json at start, so an agent restarted mid-way keeps the clock). */
const goneWatch = (config: HostLink, dial: Dial, forget: (sandboxUrl: string) => Promise<void>, goneStore: LinkGoneStore, now: () => number, linkLog: Log) => {
    let attempts = 0;
    // SAFETY: the resident hands over the link as device.json holds it, which carries this mark when the store wrote one.
    let goneSince = (config as MarkedLink).goneSince;
    // A link said to be gone dials nothing: it asks the edge, now and then every hour, until the sandbox answers (dial
    // again) or the trash window has passed (forget the link, and end the loop). Answers whether to dial.
    const whileGone = async (signal: AbortSignal): Promise<boolean> => {
        // allow(product-polling): the platform pushes nothing about a sandbox it says no longer exists; one edge probe
        // an hour until it answers or the week is up
        while (goneSince !== undefined && !signal.aborted) {
            // one look an hour, by design
            const step = goneLinkStep(goneSince, now(), (await dial.gone?.(config.sandboxUrl)) === true);
            if (step === "dial") {
                goneSince = undefined;
                attempts = 0;
                linkLog("answers again, so it is not gone after all: dialling it again.");
                // once, as the loop ends
                await goneStore.mark(config, undefined).catch((error: unknown) => linkLog(`could not clear its gone mark (${errorMessage(error)})`));
                return true;
            }
            if (step === "forget") {
                linkLog(
                    "the platform still says this sandbox no longer exists, a week on: this link is forgotten. Connect again from the sandbox to restore it.",
                );
                // once, as the loop ends
                await forget(config.sandboxUrl).catch((error: unknown) => linkLog(`could not drop the link (${String(error)})`));
                return false;
            }
            // ditto
            await sleep(GONE_RECHECK_MS, { signal });
        }
        return !signal.aborted;
    };
    // Asked before a dial that follows enough failed ones: the edge's final verdict marks the link gone (said once,
    // with the day it will be forgotten), and the link then waits in `whileGone` rather than dialling.
    const askEdgeFirst = async (): Promise<void> => {
        attempts += 1;
        if (goneSince !== undefined || !probesFirst(attempts) || (await dial.gone?.(config.sandboxUrl)) !== true) {
            return;
        }
        goneSince = now();
        const untilUtcDay = new Date(goneSince + GONE_RETIRE_MS).toISOString().slice(0, 10);
        linkLog(
            `the platform says this sandbox no longer exists, so this link stops dialling it after ${attempts - 1} failed attempts. It is asked again every hour, and forgotten on ${untilUtcDay} unless it answers; connecting again from the sandbox restores it before then.`,
        );
        await goneStore.mark(config, goneSince).catch((error: unknown) => linkLog(`could not record that it is gone (${errorMessage(error)})`));
    };
    return {
        // Before each dial: whether to dial at all.
        beforeDial: async (signal: AbortSignal): Promise<boolean> => {
            await askEdgeFirst();
            return await whileGone(signal);
        },
        // The failures behind the link no longer count toward asking the edge: it opened, or it is known to be starting.
        forgive: (): void => {
            attempts = 0;
        },
    };
};

export const connect = (
    config: HostLink,
    version: string,
    log: Log,
    dial: Dial = realDial,
    forget = forgetLink,
    indicator: Indicator = machineIndicator(),
    goneStore: LinkGoneStore = fileGoneStore,
    now: () => number = Date.now,
): DeviceLink => {
    // Every line this link writes names the sandbox it is about. One agent holds a link per sandbox and the dial
    // agent's own complaints carry no address, so a machine with five links wrote "disconnected (1002); 7172 failed
    // attempts" for two days without ever saying whose — and nothing in the log could tell the dead ones apart.
    const linkLog: Log = (message) => log(`${config.sandboxUrl}: ${message}`);
    // The live grant, replaced by the sandbox's `setScopes` on every connect, so a scope turned off is enforced
    // from the new session's first call.
    let scopes: DeviceScopes = config.scopes;
    // The socket this link is on now, and the daemon address it dialled (what a tunnel back to the sandbox dials).
    let held: WebSocket | undefined;
    let linkBase: string | undefined;
    const gone = goneWatch(config, dial, forget, goneStore, now, linkLog);
    const sleeping = sleepWatch(config, dial, now, linkLog);
    const handler = new RPCHandler(
        createHostRouter({
            sandboxUrl: config.sandboxUrl,
            scopes: () => scopes,
            setScopes: (next) => {
                scopes = next;
                // The persistence for this link's cache alone, written by the connection, which owns the link's entry
                // in the file. Unawaited: the live grant above already enforces.
                void rememberScopes(config.sandboxUrl, next).catch((error: unknown) =>
                    linkLog(`could not save the permissions it pushed (${errorMessage(error)}); this connection enforces them regardless.`),
                );
            },
            log,
            linkBase: () => linkBase,
        }),
    );

    const link = dialPeer<WebSocket>({
        open: async (signal) => {
            // A sleeping sandbox first; its backstop dial asks no edge probe, since ic lists it and it is not gone.
            await sleeping.whileAsleep(signal);
            if (sleeping.asleepSince() === undefined && !(await gone.beforeDial(signal))) {
                return undefined;
            }
            const { base, local } = await dial.resolveBase(config.sandboxUrl, config.token);
            if (signal.aborted) {
                return undefined;
            }
            if (local) {
                loopbackUrls.add(config.sandboxUrl);
            }
            linkBase = base;
            return {
                socket: dial.socket(hostConnectUrl(base)),
                // The loopback case is logged; it's the one fact about this connection the link's own address doesn't
                // carry. The address itself comes from the prefix above, which every line of this link's carries.
                said: `connected${local ? ` over loopback (${base})` : ""} as "${config.id}"`,
            };
        },
        hello: () => ({ type: "hello", token: config.token, version }),
        attach: (ws) => {
            held = ws;
            gone.forgive();
            sleeping.opened();
            // A link that is gone drives nothing; only its latest socket speaks for it, as one abandoned may close late.
            ws.addEventListener("close", () => {
                if (held === ws) {
                    indicator.release(config.sandboxUrl);
                }
            });
            handler.upgrade(ws);
        },
        backoff: createBackoff(PEER_LINK_BACKOFF),
        longOutageMs: DEVICE_LONG_OUTAGE_MS,
        /* The deadline that makes a dead link NOTICEABLE, and on this door it is the one that matters most. */
        silenceMs: peerLinkSilenceMs(HOST_HEARTBEAT_MS),
        log: sleeping.quiet(linkLog),
        // 1008 is the sandbox having read its enrollments and not found this one, so the link is dropped rather than redialled.
        revoked: () => {
            linkLog(
                "the sandbox refused this device's enrollment: it was revoked there, so this link is dropped. Connect again from the sandbox to restore it.",
            );
            void forget(config.sandboxUrl).catch((error: unknown) => linkLog(`could not drop the revoked link (${String(error)})`));
        },
    });
    return {
        ...link,
        // A sandbox the keeper knows is starting (it woke it) is booting, not gone (2026-10-19): the dials that fail while
        // it boots go straight out rather than asking the edge first, as the dials of its sleep had come to.
        retryNow: () => {
            gone.forgive();
            sleeping.woke();
            link.retryNow();
        },
        asleepSince: sleeping.asleepSince,
    };
};
