import { randomBytes } from "node:crypto";
import { DEVICE_MEDIA_PATH, DEVICE_TERMINAL_PATH } from "@intentic/sandbox-contract/browser-wire";
import type { AuditAction, AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type {
    RemoteAccessAllow as RemoteAllow,
    RemoteIceServer,
    RemoteOpenTerminalInput,
    RemoteScreen,
    RemoteService,
    RemoteServiceChangeInput,
    RemoteStatus,
    RemoteTerminalOpened,
    RemoteToken,
} from "@intentic/sandbox-contract/schemas/remote-access";
import type { RemoteServiceAction, RemoteStartInput } from "@intentic/sandbox-contract/schemas/device-remote";
import { parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { errorMessage } from "@intentic/base/errors";
import { ORPCError } from "@orpc/server";
import type { Logger } from "pino";
import { mintMediaToken } from "../../browser/media/media-token.js";
import { opt } from "../../opt.js";
import type { DeviceUplinksReport } from "../../netd/netd-link.js";
import type { NetdUplinks } from "./netd-uplinks.js";
import type { RemoteInfo } from "./remote-device.js";
import { type ConnectionEnvironments, fromRemoted, offeredEnvironments, servesScreen, toRemoted } from "./remote-environments.js";
import { digestOf, type RemoteKeys, type RemoteKeyStore, uplinkIdOf } from "./remote-keys.js";
import { RemotedRefused, type RemotedControl } from "./remoted-control.js";

/* A PERSON'S REMOTE SCREEN AND TERMINALS ON ONE OF THE OWNER'S COMPUTERS (2026-11-20). The daemon only decides and mints:
   who may open what, starting the computer's remoted through its machine agent on the first open (`remoteStart`), the
   uplink registration netd admits remoted's dial by, and the castd-format token each socket opens with. Every byte of a
   picture and every keystroke goes browser → netd → the uplink → remoted, never through here.

   Who may: Full access (the owner, a maintainer) drives and opens terminals, as for every other act on the owner's
   devices from the editor (devices.routes.ts `requireMaintainer`); a member below it is refused at the route
   (remote.routes.ts), and `full: false` (a read-only screen, no terminals) is kept for a caller the routes may admit
   later. The computer's own switches bound both. Every open and close is in the audit log.

   A Windows computer's lock screen and administrator prompts need remoted's own Windows service there (the device
   contract's `remoteService`): anyone who may see the device reads whether it is set up, and Full access alone sets it
   up, updates or removes it, which the person at that computer still has to say yes to. Each change is audited.

   (2026-12-01) The sandbox's own hearing (hosts/audio/) keeps remoted up too, with no person on it: an audio hold,
   refcounted, taken by the broker for each device stream it reads and released when the stream closes. Only an agent
   advertising the `audio` feature is asked; the broker audits each stream, never this.

   (2026-12-27) One of the owner's phones is asked the same way, through its own link (phones/phone-remote.ts): its app
   dials the same uplink and serves the same routes, so everything from the token on is a computer's. It has no terminal
   and no service, and lets its uplink go once nobody watches, so its screen is opened again rather than refreshed.

   (2026-12-02) Its cameras (hosts/camera/) the same way: a camera hold for each device stream, snapshot or controls call
   the camera broker makes, only on an agent advertising `camera` (the link's `cameraRefusal`). */

// A token opens sockets this long; the editor asks `refresh` before it lapses, and an open socket outlives its newest
// token by the media grace (browser-wire's MEDIA_TOKEN_GRACE_SECONDS).
const REMOTE_TOKEN_TTL_MS = 120_000;

// How long an open waits for remoted's uplink to reach netd once the agent started it; the agent waits ~10 s itself.
const UPLINK_PATIENCE_MS = 15_000;

// How often a device that went away has its uplink withdrawn.
const SWEEP_MS = 30_000;

const SCREEN_PREFIX = "screen-";
const TERMINAL_PREFIX = "t-";
const SESSION = /^[A-Za-z0-9_-]{1,64}$/u;

const NETD_TOO_OLD = "This sandbox's network daemon is too old to carry a remote screen. Restart the sandbox to update it.";

// Who is asking: for the audit log, and whether they hold Full access (drive, terminals) or may only watch.
export interface RemoteCaller {
    readonly actor: AuditActor;
    readonly full: boolean;
}

// The device as its machine agent, or the app on a phone, serves it: why it cannot run remote access now, and starting it.
export interface RemoteLink {
    // Offline, or an agent too old to have remote access; undefined when it can.
    readonly refusal: (device: string) => string | undefined;
    readonly online: (device: string) => boolean;
    readonly start: (device: string, input: RemoteStartInput) => Promise<RemoteInfo>;
    // remoted's Windows service on the device, read or changed by its agent; throws, saying why, on one that cannot.
    readonly service: (device: string, action: RemoteServiceAction) => Promise<RemoteService>;
    // The card's switches, before remoted has said.
    readonly cardAllows: (device: string) => Promise<RemoteAllow>;
    // The connection's own environment and its card's distros with a connection of their own (remote-environments.ts).
    readonly environments: (device: string) => ConnectionEnvironments;
    // Offline, or an agent too old to serve its sound (no `audio` feature); undefined when it can.
    readonly audioRefusal: (device: string) => string | undefined;
    // The card's two hearing switches, before remoted has said.
    readonly cardHears: (device: string) => Promise<CardHears>;
    // Offline, or an agent too old to lend its cameras (no `camera` feature); undefined when it can. Absent: no camera
    // can be held (a link that predates them).
    readonly cameraRefusal?: (device: string) => string | undefined;
    // The device lets its uplink go when nobody watches (a phone's battery): a screen whose uplink is down is gone, to be
    // opened again. Absent: it dials again by itself for as long as its switches are on, as remoted does.
    readonly restsBetween?: true;
}

// The card's hearing switches (DeviceScopesSchema's `hearOutput`, `hearMic`).
export interface CardHears {
    readonly hearOutput: boolean;
    readonly hearMic: boolean;
}

// One holder's claim on a device's remoted for the sandbox's own sensors on it: its sound, its cameras. `up` has remoted running with its uplink at netd (starting it
// through the agent when it is not) and answers the uplink id whose socket serves the stream; it throws CONFLICT, saying
// why, when it cannot. Called again on every reconnect. `release` is the holder's last word; a second one does nothing.
export interface SensorHold {
    readonly up: () => Promise<string>;
    readonly release: () => void;
}

export interface RemoteAccessDeps {
    // What serves the device, by the kind of its card: a computer's machine agent, or a phone's app.
    readonly link: (device: string) => Promise<RemoteLink>;
    readonly keys: RemoteKeyStore;
    readonly control: (uplinkId: string) => RemotedControl;
    readonly iceServers: () => Promise<readonly RemoteIceServer[]>;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
}

export interface RemoteAccess {
    readonly status: (device: string, caller: RemoteCaller) => Promise<RemoteStatus>;
    readonly openScreen: (device: string, monitor: string | undefined, caller: RemoteCaller) => Promise<RemoteScreen>;
    readonly openTerminal: (input: RemoteOpenTerminalInput, caller: RemoteCaller) => Promise<RemoteTerminalOpened>;
    readonly attachTerminal: (device: string, session: string, caller: RemoteCaller) => Promise<RemoteTerminalOpened>;
    readonly refresh: (device: string, session: string, caller: RemoteCaller) => Promise<RemoteToken>;
    readonly closeTerminal: (device: string, session: string, caller: RemoteCaller) => Promise<void>;
    readonly service: (device: string, caller: RemoteCaller) => Promise<RemoteService>;
    readonly changeService: (device: string, action: RemoteServiceChangeInput["action"], caller: RemoteCaller) => Promise<RemoteService>;
    // A member's access went: every remoted ends its viewers' sockets and refuses the tokens minted before now, and the
    // viewers still entitled dial again with fresh ones.
    readonly dropViewers: (reason: string) => Promise<void>;
    // netd's uplinks, once the link to it is up (netd-door.ts); undefined while there is none.
    readonly useNetd: (uplinks: NetdUplinks | undefined) => void;
    // netd's report of where the uplinks stand, handed to them.
    readonly heard: (report: DeviceUplinksReport) => void;
    // A claim on `device`'s remoted for the sandbox's own hearing, held by no person (above).
    readonly holdAudio: (device: string) => SensorHold;
    // The devices held for audio now, each with its count of holds.
    readonly audioHolds: () => ReadonlyMap<string, number>;
    // A claim on `device`'s remoted for the sandbox's own sight of its cameras, held by no person (above).
    readonly holdCamera: (device: string) => SensorHold;
    readonly cameraHolds: () => ReadonlyMap<string, number>;
    readonly stop: () => void;
}

const conflict = (message: string): ORPCError<"CONFLICT", undefined> => new ORPCError("CONFLICT", { message });
const notFound = (message: string): ORPCError<"NOT_FOUND", undefined> => new ORPCError("NOT_FOUND", { message });
const forbidden = (message: string): ORPCError<"FORBIDDEN", undefined> => new ORPCError("FORBIDDEN", { message });

const NO_ALLOW: RemoteAllow = { view: false, control: false, terminal: false };

// Why a caller can open nothing on a device that allows this, or undefined when they can open something.
const switchedOff = (device: string, allow: RemoteAllow, caller: RemoteCaller): string | undefined => {
    if (allow.view || (caller.full && allow.terminal)) {
        return undefined;
    }
    return caller.full
        ? `Remote access is off on "${device}". Turn on viewing, control or terminals on its card to use it from here.`
        : `Watching the screen is off on "${device}". Its owner can turn it on on the device's card.`;
};

// A screen's session: `screen-<monitor>`, the asked monitor, else the primary one, else the first, else `0`.
const screenSession = (info: RemoteInfo | undefined, asked: string | undefined): string => {
    const monitors = info?.monitors ?? [];
    const id = asked ?? monitors.find((monitor) => monitor.primary)?.id ?? monitors[0]?.id ?? "0";
    if (asked !== undefined && monitors.length > 0 && !monitors.some((monitor) => monitor.id === asked)) {
        throw notFound(`no monitor "${asked}" on this device`);
    }
    const session = `${SCREEN_PREFIX}${id}`;
    if (!SESSION.test(session)) {
        throw notFound(`the monitor "${id}" has no name a screen can open under`);
    }
    return session;
};

// What the daemon holds while it runs: netd's uplinks once the link is up, what remoted last said of each device it runs
// on (by connection key), and the start an open is already waiting on, which a second open waits on rather than
// starting the device twice.
interface Held {
    readonly deps: RemoteAccessDeps;
    readonly now: () => number;
    netd: NetdUplinks | undefined;
    readonly running: Map<string, { readonly uplinkId: string; readonly info: RemoteInfo; readonly link: RemoteLink }>;
    readonly starting: Map<string, Promise<RemoteInfo>>;
    // Audio and camera holds per device; a device leaves its map with its last hold.
    readonly audio: Map<string, number>;
    readonly camera: Map<string, number>;
}

const tokenOf = (held: Held, keys: RemoteKeys, scope: string, readOnly: boolean): RemoteToken => {
    const issuedAt = held.now();
    const expiresAt = issuedAt + REMOTE_TOKEN_TTL_MS;
    return { token: mintMediaToken(Buffer.from(keys.mediaKey, "base64url"), { session: scope, expiresAt, readOnly, issuedAt }), expiresAt };
};

// What is recorded of a device's remote access, named below `device.remote.`.
type RemoteAct = AuditAction extends infer Action ? (Action extends `device.remote.${infer Act}` ? Act : never) : never;

const record = (held: Held, caller: RemoteCaller, action: RemoteAct, device: string, details: Readonly<Record<string, string | boolean>>): void => {
    held.deps.audit({ actor: caller.actor, action: `device.remote.${action}`, target: device, details: { ...details } });
};

// Why the link cannot serve a device right now, or undefined; `RemoteLink.refusal` for a person's screen or terminal.
type Refusal = (link: RemoteLink, device: string) => string | undefined;
const forPerson: Refusal = (link, device) => link.refusal(device);

// Why nothing can start on the device right now, or undefined.
const refusalOf = (held: Held, link: RemoteLink, device: string, refusal: Refusal): string | undefined =>
    held.netd?.supported() === true ? refusal(link, device) : NETD_TOO_OLD;

// The setting's servers as the URLs remoted gathers from (`stun:host:port`), each once. Pure.
const iceUrlsOf = (servers: readonly RemoteIceServer[]): string[] => [...new Set(servers.flatMap((server) => server.urls))];

// The agent starts remoted with the device's pair and the setting's STUN servers, and waits for its uplink; then netd
// must hear it too.
const start = async (
    held: Held,
    link: RemoteLink,
    device: string,
    uplinkId: string,
    keys: RemoteKeys,
    uplinks: NetdUplinks,
    iceServers: readonly string[],
): Promise<RemoteInfo> => {
    let info: RemoteInfo;
    try {
        info = await link.start(device, {
            device: uplinkId,
            uplinkToken: keys.uplinkToken,
            mediaKey: keys.mediaKey,
            iceServers: [...iceServers],
        });
    } catch (error) {
        // Refused (every switch off, most often): nothing of this pair is let dial, and a later start mints a new one.
        uplinks.withdraw(uplinkId);
        held.deps.keys.forget(uplinkId);
        held.deps.logger.info({ device, err: errorMessage(error) }, "remote access: the device did not start remoted");
        throw conflict(`"${device}" did not start its remote access: ${errorMessage(error)}`);
    }
    if (!(await uplinks.whenConnected(uplinkId, UPLINK_PATIENCE_MS))) {
        throw conflict(`"${device}" started its remote access, but it did not reach this sandbox. Check that it can reach the sandbox's address.`);
    }
    held.deps.logger.info({ device, version: info.version }, "remote access: remoted is up");
    return info;
};

const startOnce = (
    held: Held,
    link: RemoteLink,
    device: string,
    uplinkId: string,
    keys: RemoteKeys,
    uplinks: NetdUplinks,
    iceServers: readonly string[],
): Promise<RemoteInfo> => {
    const already = held.starting.get(device);
    if (already !== undefined) {
        return already;
    }
    const started = start(held, link, device, uplinkId, keys, uplinks, iceServers).finally(() => held.starting.delete(device));
    held.starting.set(device, started);
    return started;
};

// remoted running for the device with its uplink up, starting it through the agent when it is not; refused for the
// reason `refusal` gives (a person's: no remote feature; audio's: no audio feature).
const ensure = async (
    held: Held,
    link: RemoteLink,
    device: string,
    refusal: Refusal = forPerson,
): Promise<{ readonly uplinkId: string; readonly info: RemoteInfo; readonly iceServers: readonly RemoteIceServer[] }> => {
    const uplinks = held.netd;
    const refused = refusalOf(held, link, device, refusal);
    if (refused !== undefined || uplinks === undefined) {
        throw conflict(refused ?? NETD_TOO_OLD);
    }
    const uplinkId = uplinkIdOf(device);
    // The setting is read before anything is registered: two opens racing still register the uplink once.
    const [rawIceServers] = await Promise.all([held.deps.iceServers(), held.deps.keys.load()]);
    const iceServers = iceUrlsOf(rawIceServers);
    // On disk before anything is registered: a pair the next daemon could not read back would leave the device dialling a
    // token nobody knows. One a failed start took back meanwhile is made anew.
    let keys: RemoteKeys;
    do {
        keys = held.deps.keys.of(uplinkId);
        await held.deps.keys.saved(uplinkId);
    } while (held.deps.keys.of(uplinkId) !== keys);
    uplinks.register(uplinkId, digestOf(keys.uplinkToken));
    const said = uplinks.connected(uplinkId) ? await held.deps.control(uplinkId).info() : undefined;
    const info = said ?? (await startOnce(held, link, device, uplinkId, keys, uplinks, iceServers));
    held.running.set(device, { uplinkId, info, link });
    return { uplinkId, info, iceServers: rawIceServers };
};

// The device's keys, for a token on a session it already serves; none is a device remote access never ran on.
const keysForUplink = async (held: Held, device: string, uplinkId: string): Promise<RemoteKeys> => {
    await held.deps.keys.load();
    if (!held.deps.keys.has(uplinkId)) {
        throw notFound(`remote access has not run on "${device}"`);
    }
    return held.deps.keys.of(uplinkId);
};

const keysFor = (held: Held, device: string): Promise<RemoteKeys> => keysForUplink(held, device, uplinkIdOf(device));

const requireFull = (caller: RemoteCaller, what: string): void => {
    if (!caller.full) {
        throw forbidden(`only someone with Full access to this sandbox can ${what} on the owner's devices`);
    }
};

const attached = (held: Held, uplinkId: string, session: string, keys: RemoteKeys): RemoteTerminalOpened => ({
    session,
    path: `${DEVICE_TERMINAL_PATH}/${uplinkId}/${session}`,
    ...tokenOf(held, keys, `terminal/${session}`, false),
});

// What the device allows and serves, without starting anything: remoted's own word while its uplink is up, else the
// card's switches and whatever remoted said last. Environments in the PC's names, and no screen on a distro's
// connection (remote-environments.ts).
const status = async (held: Held, device: string, caller: RemoteCaller): Promise<RemoteStatus> => {
    const link = await held.deps.link(device);
    const refused = refusalOf(held, link, device, forPerson);
    const uplinkId = uplinkIdOf(device);
    const up = refused === undefined && held.netd?.connected(uplinkId) === true;
    const control = held.deps.control(uplinkId);
    const [info, terminalsRead] = up
        ? await Promise.all([control.info(), caller.full ? control.terminals() : Promise.resolve(undefined)])
        : [held.running.get(device)?.info, undefined];
    const allow = up && info !== undefined ? info.allow : await link.cardAllows(device).catch(() => NO_ALLOW);
    const environments = link.environments(device);
    const screen = servesScreen(environments);
    const off = refused ?? switchedOff(device, { ...allow, view: allow.view && screen }, caller);
    const listed = terminalsRead ?? [];
    const terminals = listed.map((terminal) => ({ ...terminal, environment: fromRemoted(terminal.environment, environments) }));
    return {
        acceptsContainer: true,
        available: off === undefined,
        ...opt("reason", off),
        allow,
        monitors: screen ? (info?.monitors ?? []) : [],
        ...opt("screenReason", screen ? info?.screenReason : undefined),
        environments: offeredEnvironments(info?.environments ?? [], environments),
        terminals,
    };
};

const openScreen = async (held: Held, device: string, monitor: string | undefined, caller: RemoteCaller): Promise<RemoteScreen> => {
    const link = await held.deps.link(device);
    if (!servesScreen(link.environments(device))) {
        throw conflict(`"${device}" is a WSL distro: the computer's screen is its Windows side's. Open it on "${parseHostConnection(device).card}".`);
    }
    const { uplinkId, info, iceServers } = await ensure(held, link, device);
    if (!info.allow.view) {
        throw conflict(`Watching the screen is off on "${device}".`);
    }
    // remoted's own word that it has no screen (no display yet): a grant would only dial a session that never answers.
    if (info.monitors.length === 0 && info.screenReason !== undefined) {
        throw conflict(`"${device}" has no screen to show: ${info.screenReason}`);
    }
    const session = screenSession(info, monitor);
    const readOnly = !(caller.full && info.allow.control);
    const opened = tokenOf(held, held.deps.keys.of(uplinkId), `media/${session}`, readOnly);
    record(held, caller, "screen.open", device, { session, readOnly });
    return { session, path: `${DEVICE_MEDIA_PATH}/${uplinkId}/${session}`, readOnly, iceServers: [...iceServers], ...opened };
};

const openTerminal = async (held: Held, input: RemoteOpenTerminalInput, caller: RemoteCaller): Promise<RemoteTerminalOpened> => {
    requireFull(caller, "open a terminal");
    const link = await held.deps.link(input.device);
    const environments = link.environments(input.device);
    const asked = toRemoted(input.environment, environments, input.device);
    if (!asked.ok) {
        throw conflict(asked.reason);
    }
    const { uplinkId, info } = await ensure(held, link, input.device);
    if (!info.allow.terminal) {
        throw conflict(`Terminals are off on "${input.device}".`);
    }
    const control = held.deps.control(uplinkId);
    const { shell, container, cwd, cols, rows } = input;
    // On the first open we have only the machine agent's remoteStart answer. Ask the running remoted itself before
    // sending a field an older build could ignore, leaving the person at a prompt on the host.
    if (container !== undefined) {
        const features = info.features ?? (await control.info())?.features;
        if (features?.includes("container-terminal") !== true) {
            throw conflict(`Update remote access on "${input.device}" to open a terminal inside a container.`);
        }
    }
    const session = `${TERMINAL_PREFIX}${randomBytes(12).toString("base64url")}`;
    try {
        const made = await control.openTerminal({ session, environment: asked.environment, shell, ...opt("container", container), cwd, cols, rows });
        record(held, caller, "terminal.open", input.device, { session, environment: fromRemoted(made.environment, environments), ...opt("container", container) });
    } catch (error) {
        throw error instanceof RemotedRefused ? conflict(`"${input.device}" did not open a terminal: ${error.message}`) : error;
    }
    return attached(held, uplinkId, session, held.deps.keys.of(uplinkId));
};

const attachTerminal = async (held: Held, device: string, session: string, caller: RemoteCaller): Promise<RemoteTerminalOpened> => {
    requireFull(caller, "attach to a terminal");
    const uplinkId = uplinkIdOf(device);
    const listed = held.netd?.connected(uplinkId) === true ? await held.deps.control(uplinkId).terminals() : undefined;
    if (listed?.some((terminal) => terminal.session === session) !== true) {
        throw notFound(`no terminal "${session}" is open on "${device}"`);
    }
    record(held, caller, "terminal.attach", device, { session });
    return attached(held, uplinkId, session, await keysFor(held, device));
};

// A fresher token for an open socket: a terminal's for Full access only, a screen's read-only as an open would mint it.
const refresh = async (held: Held, device: string, session: string, caller: RemoteCaller): Promise<RemoteToken> => {
    if (session.startsWith(TERMINAL_PREFIX)) {
        requireFull(caller, "use a terminal");
        return tokenOf(held, await keysFor(held, device), `terminal/${session}`, false);
    }
    if (!session.startsWith(SCREEN_PREFIX)) {
        throw notFound(`no screen or terminal "${session}"`);
    }
    const uplinkId = uplinkIdOf(device);
    if (held.netd?.connected(uplinkId) !== true && (await held.deps.link(device)).restsBetween === true) {
        throw notFound(`"${device}" stopped showing its screen; it has to be opened again`);
    }
    // After a daemon restart nothing is remembered of the device yet: remoted, whose uplink outlived it, says.
    const known = held.running.get(device)?.info;
    const [said, keys] = await Promise.all([
        known !== undefined
            ? Promise.resolve(known)
            : held.netd?.connected(uplinkId) === true
              ? held.deps.control(uplinkId).info()
              : Promise.resolve(undefined),
        keysForUplink(held, device, uplinkId),
    ]);
    return tokenOf(held, keys, `media/${session}`, !(caller.full && said?.allow.control === true));
};

const closeTerminal = async (held: Held, device: string, session: string, caller: RemoteCaller): Promise<void> => {
    requireFull(caller, "close a terminal");
    const uplinkId = uplinkIdOf(device);
    if (held.netd?.connected(uplinkId) !== true || !(await held.deps.control(uplinkId).closeTerminal(session))) {
        throw notFound(`no terminal "${session}" is open on "${device}"`);
    }
    record(held, caller, "terminal.close", device, { session });
};

// The device's agent asked about remoted's Windows service; whatever stopped it from answering is the person's reason.
const askService = async (held: Held, device: string, action: RemoteServiceAction): Promise<RemoteService> => {
    try {
        return await (await held.deps.link(device)).service(device, action);
    } catch (error) {
        throw conflict(errorMessage(error));
    }
};

// Set up (or updated) or removed through the prompt on the computer, and recorded however it ended.
const changeService = async (held: Held, device: string, action: RemoteServiceChangeInput["action"], caller: RemoteCaller): Promise<RemoteService> => {
    requireFull(caller, action === "install" ? "set up the lock-screen service" : "remove the lock-screen service");
    try {
        const answer = await askService(held, device, action);
        const outcome = answer.declined === true ? "declined" : answer.error === undefined ? "done" : "failed";
        record(held, caller, `service.${action}`, device, { outcome, installed: answer.installed });
        return answer;
    } catch (error) {
        record(held, caller, `service.${action}`, device, { outcome: "failed", reason: errorMessage(error) });
        throw error;
    }
};

// Why the device cannot be heard: offline, or its agent without the `audio` feature.
const forAudio: Refusal = (link, device) => link.audioRefusal(device);

// Why the device's cameras cannot be seen: a link without cameras, the device offline, or its agent without the
// `camera` feature.
const forCamera: Refusal = (link, device) =>
    link.cameraRefusal === undefined ? `This sandbox cannot see through "${device}"'s cameras.` : link.cameraRefusal(device);

// One hold on the device's remoted for a sensor (`what` it is held for, in the words a stale hold is refused with),
// counted in `counts` from now until its release.
const holdSensor = (held: Held, counts: Map<string, number>, device: string, what: string, refusal: Refusal): SensorHold => {
    counts.set(device, (counts.get(device) ?? 0) + 1);
    let released = false;
    return {
        up: async () => {
            if (released) {
                throw conflict(`the hold on "${device}"'s ${what} was already released`);
            }
            return (await ensure(held, await held.deps.link(device), device, refusal)).uplinkId;
        },
        release: () => {
            if (released) {
                return;
            }
            released = true;
            const left = (counts.get(device) ?? 1) - 1;
            if (left > 0) {
                counts.set(device, left);
            } else {
                counts.delete(device);
            }
        },
    };
};

// Withdraws the uplink of every device that went away.
const sweep = (held: Held): void => {
    for (const [device, { uplinkId, link }] of held.running) {
        if (!link.online(device)) {
            held.netd?.withdraw(uplinkId);
            held.running.delete(device);
            held.deps.logger.info({ device }, "remote access: the device went away; its uplink is withdrawn");
        }
    }
};

// (2026-12-08) Every device this sandbox holds keys for and netd's first report does not name is registered again under
// the same token: netd restarted with the container and lost its registrations, while remoted on the computer still
// dials with the token it was started with and would be refused (401) until someone opened its screen. A device netd
// already names keeps its registration (a daemon that restarted alone), since another digest would close its uplink.
const restore = (held: Held, devices: readonly string[]): void => {
    const named = new Set(devices);
    const lost = held.deps.keys.held().filter((uplinkId) => !named.has(uplinkId));
    for (const uplinkId of lost) {
        held.netd?.register(uplinkId, digestOf(held.deps.keys.of(uplinkId).uplinkToken));
    }
    if (lost.length > 0) {
        held.deps.logger.info({ devices: lost }, "remote access: registered again the uplinks netd did not know of");
    }
};

// What an earlier daemon left registered and this one holds no keys for is withdrawn.
const reconcile = (held: Held, devices: readonly string[]): void => {
    for (const uplinkId of devices) {
        if (!held.deps.keys.has(uplinkId)) {
            held.netd?.withdraw(uplinkId);
        }
    }
};

export const createRemoteAccess = (deps: RemoteAccessDeps): RemoteAccess => {
    const held: Held = { deps, now: deps.now ?? Date.now, netd: undefined, running: new Map(), starting: new Map(), audio: new Map(), camera: new Map() };
    let unreport: (() => void) | undefined;
    // Only while netd's link is up: nothing is registered without one.
    let sweeping: ReturnType<typeof setInterval> | undefined;
    const stop = (): void => {
        clearInterval(sweeping);
        sweeping = undefined;
        unreport?.();
        unreport = undefined;
    };
    return {
        status: (device, caller) => status(held, device, caller),
        openScreen: (device, monitor, caller) => openScreen(held, device, monitor, caller),
        openTerminal: (input, caller) => openTerminal(held, input, caller),
        attachTerminal: (device, session, caller) => attachTerminal(held, device, session, caller),
        refresh: (device, session, caller) => refresh(held, device, session, caller),
        closeTerminal: (device, session, caller) => closeTerminal(held, device, session, caller),
        // Anyone who may see the device reads it (the routes decide who that is).
        service: (device) => askService(held, device, "status"),
        changeService: (device, action, caller) => changeService(held, device, action, caller),
        // Every uplink netd holds up, those an earlier daemon started included.
        dropViewers: async (reason) => {
            const up = (held.netd?.registered() ?? []).filter((uplinkId) => held.netd?.connected(uplinkId) === true);
            await Promise.all(up.map(async (uplinkId) => await deps.control(uplinkId).dropViewers({ reason })));
        },
        useNetd: (uplinks) => {
            stop();
            held.netd = uplinks;
            held.running.clear();
            if (uplinks !== undefined) {
                // Only the first report restores: a later one leaves out what this daemon withdrew (a device gone away).
                let restored = false;
                const heardOf = (devices: readonly string[]): void => {
                    if (held.netd !== uplinks) {
                        return;
                    }
                    if (!restored) {
                        restored = true;
                        restore(held, devices);
                    }
                    reconcile(held, devices);
                };
                unreport = uplinks.onReport((devices) => {
                    void deps.keys.load().then(
                        () => heardOf(devices),
                        (error: unknown) => deps.logger.warn({ err: error }, "remote access: the devices' keys could not be read, so no uplink is registered again"),
                    );
                });
                // allow(product-polling): a device gone away is withdrawn after a lapse (a deadline); only while netd's link is up, and every report reconciles at once.
                sweeping = setInterval(() => sweep(held), SWEEP_MS);
                sweeping.unref?.();
            }
        },
        heard: (report) => held.netd?.heard(report),
        holdAudio: (device) => holdSensor(held, held.audio, device, "sound", forAudio),
        audioHolds: () => new Map(held.audio),
        holdCamera: (device) => holdSensor(held, held.camera, device, "cameras", forCamera),
        cameraHolds: () => new Map(held.camera),
        stop,
    };
};
