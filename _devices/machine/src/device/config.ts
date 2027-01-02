import type { BigIntStats } from "node:fs";
import { readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { queueOnFile, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { writeSecretFile } from "@intentic/local-agent";
import { type DeviceScopes, deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import type { PeerLinkState, PeerOutage } from "@intentic/sandbox-contract/peer-dial";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { baseDir } from "../config.js";

// Device state lives at ~/.intentic/machine/device.json and audit.jsonl; permissions come from writeSecretFile.
export const configPath = join(baseDir, "device.json");
export const auditPath = join(baseDir, "audit.jsonl");

/* WHAT EACH LINK'S SOCKET IS DOING, stamped by the resident agent for the processes that are not it. */
export const linkStatePath = join(baseDir, "links.tick");

// How often the agent stamps, and the age past which a reader treats the stamp as no answer. Four ticks of
// slack, so a machine busy enough to miss one does not report its links as unknown.
export const LINK_STAMP_MS = 5_000;
export const LINK_STAMP_STALE_MS = LINK_STAMP_MS * 4;

// One link as the processes that are not the agent see it: what its socket is doing, — only while something is wrong —
// how long it has been wrong for, since when the platform has said its sandbox no longer exists (the link's
// `goneSince` in device.json, connection.ts), since when it has been waiting for its sandbox to wake rather than dialling
// it (connection.ts `sleepWatch`), and since when an open one has been open without a break. `status` renders the state
// and the sleep, the capability card counts `goneSince`, and the probation watch goes by `openSince`.
export interface LinkReading {
    readonly state: PeerLinkState;
    readonly outage?: PeerOutage;
    readonly goneSince?: number;
    readonly asleepSince?: number;
    readonly openSince?: number;
}

interface LinkStateStamp {
    readonly at: number;
    readonly links: Readonly<Record<string, LinkReading>>;
}

// Best-effort, like the sync half's heartbeat: a stamp that fails to write costs one `status` its live answer,
// and must never be able to take a connection down with it.
export const stampLinkStates = async (links: Readonly<Record<string, LinkReading>>): Promise<void> => {
    await writeFileAtomic(linkStatePath, JSON.stringify({ at: Date.now(), links } satisfies LinkStateStamp)).catch(() => undefined);
};

// Anything but a whole stamp is no answer; the next stamp is seconds away.
const parseStamp = (raw: string | undefined): LinkStateStamp | undefined => {
    // SAFETY: only `at` and `links` are read, and `at` is checked for a number before the stamp is believed.
    const parsed = raw === undefined ? undefined : (parseJsonOr(raw, undefined) as Partial<LinkStateStamp> | null | undefined);
    return typeof parsed?.at === "number" && parsed.links !== undefined ? { at: parsed.at, links: parsed.links } : undefined;
};

// What the agent last stamped, or undefined when there is no usable answer: no file, unreadable, or too old to be
// about now. Callers report that absence as unknown rather than choosing a state to show.
export const readLinkStates = async (now = Date.now()): Promise<Readonly<Record<string, LinkReading>> | undefined> => {
    const stamped = parseStamp(await readFile(linkStatePath, "utf8").catch(() => undefined));
    return stamped === undefined || now - stamped.at > LINK_STAMP_STALE_MS ? undefined : stamped.links;
};

/* WHICH LINKS ARE GONE: only those whose sandbox the platform has said no longer exists (2026-11-17), one line drawn
   once, so the count the card shows and the set the drop removes can never disagree. Read from a stamp only: with no
   live reading there is no evidence, and the callers of this delete.
   It used to be any link that had failed twenty dials in a row, the dial loop's long-outage rung, which is about eight
   minutes: a sandbox restarting for an update, asleep, or on a laptop that was shut. The drop is offered on every
   sandbox's Devices page, so one sandbox's button took this machine away from another that was merely down, and that
   one's card read "the device is offline" until somebody paired it again. Meanwhile a link the platform had said was
   gone held no outage at all after a restart (it asks the edge rather than dialling), so the button never counted the
   links it was for. Silence proves nothing, as for folder sync (sync/gone.ts): the edge's final verdict does. */
export const unreachableIn = (stamped: Readonly<Record<string, LinkReading>>): readonly { url: string; since: number }[] =>
    Object.entries(stamped).flatMap(([url, reading]) =>
        reading.goneSince !== undefined && reading.state !== "open" ? [{ url, since: reading.goneSince }] : [],
    );

// One sandbox this device answers to. Scopes are a cache, not the source of truth: the sandbox pushes them on every
// connect; the token is the real credential, currently in a 0600 file rather than the OS keychain.
export interface HostLink {
    // Identity of the link: the key everything upserts and removes by, one sandbox per link.
    readonly sandboxUrl: string;
    // The capability id on the sandbox: this device's name and its tools' prefix there.
    readonly id: string;
    readonly token: string;
    readonly scopes: DeviceScopes;
    // sha256 of the pairing that made this link: a sandbox's setup hands one pairing to `sync setup` and then to `device
    // setup`, and the second must find it already redeemed rather than expired. Absent on a link made before 1.468.0.
    readonly pairedWith?: string;
}

// What setup writes and every command reads back: a list of links, so connecting a second sandbox doesn't overwrite the
// first.
export interface DeviceConfigFile {
    readonly links: readonly HostLink[];
}

interface CachedDeviceConfig {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly config: DeviceConfigFile;
}

// Stat-cached across the resident agent's 5-second ticks; file identity and change time catch atomic replacements
// keeping identical size and mtime, and any read or parse error clears the cache so the next tick retries.
let cachedDeviceConfig: CachedDeviceConfig | undefined;

// The config as written. A missing file is an EMPTY link list, not an error: "nothing has ever been connected here" is
// a real answer every caller has a use for. A file that EXISTS and won't parse is a genuine fault and propagates, the
// same rule the sync half's readState keeps — because the two callers that read "no links" act on it destructively:
// the agent retires its own login entry (resident.ts) and every writer below rebuilds the file from what it read.
export const readDeviceConfig = async (): Promise<DeviceConfigFile> => {
    let info: BigIntStats;
    try {
        info = await stat(configPath, { bigint: true });
    } catch (error) {
        cachedDeviceConfig = undefined;
        if (errnoCode(error) === "ENOENT") {
            return { links: [] };
        }
        throw error;
    }
    if (
        cachedDeviceConfig !== undefined &&
        cachedDeviceConfig.dev === info.dev &&
        cachedDeviceConfig.ino === info.ino &&
        cachedDeviceConfig.size === info.size &&
        cachedDeviceConfig.mtimeNs === info.mtimeNs &&
        cachedDeviceConfig.ctimeNs === info.ctimeNs
    ) {
        return cachedDeviceConfig.config;
    }
    let raw: string;
    try {
        raw = await readFile(configPath, "utf8");
    } catch (error) {
        cachedDeviceConfig = undefined;
        if (errnoCode(error) === "ENOENT") {
            return { links: [] };
        }
        throw error;
    }
    let parsed: Partial<DeviceConfigFile> | null;
    try {
        // SAFETY: `device.json` is written by `writeDeviceConfig`; the `Array.isArray(parsed?.links)` check below rejects malformed payloads as SyntaxError.
        parsed = JSON.parse(raw) as Partial<DeviceConfigFile> | null;
    } catch (error) {
        cachedDeviceConfig = undefined;
        throw error;
    }
    // Parsed JSON of another shape is as unreadable as bytes that do not parse, so it takes the same SyntaxError path.
    if (!Array.isArray(parsed?.links)) {
        cachedDeviceConfig = undefined;
        throw new SyntaxError(`${configPath} has no "links" list`);
    }
    const config: DeviceConfigFile = { ...parsed, links: parsed.links };
    cachedDeviceConfig = { dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, config };
    return config;
};

export const writeDeviceConfig = async (config: DeviceConfigFile): Promise<void> => {
    await writeSecretFile(configPath, baseDir, JSON.stringify(config, undefined, 2));
    cachedDeviceConfig = undefined;
};

const readForUpdate = async (recover: boolean): Promise<DeviceConfigFile> => {
    try {
        return await readDeviceConfig();
    } catch (error) {
        if (!recover || !(error instanceof SyntaxError)) {
            throw error;
        }
        // The write below lands on this path, so content that could not be set aside must stop it.
        await rename(configPath, `${configPath}.corrupt`).catch(undefinedIfMissing);
        return { links: [] } satisfies DeviceConfigFile;
    }
};

// Read-modify-write for every writer below, so none of them rebuild the file from `links` alone and drop another field.
// Serialized within the resident process: scope pushes and gone marks from different links can arrive together.
// A file this build cannot parse propagates: every mutation writes back what it read, and reading nothing wipes links.
// Only a person re-adding a link (`recover`) may set such a file aside as `.corrupt` and start the list again.
export const updateDeviceConfig = async (
    mutate: (config: DeviceConfigFile) => DeviceConfigFile,
    { recover = false }: { readonly recover?: boolean } = {},
): Promise<DeviceConfigFile> =>
    await queueOnFile(configPath, async () => {
        const next = mutate(await readForUpdate(recover));
        await writeDeviceConfig(next);
        return next;
    });

// Every link, or none when nothing has ever been connected, so a missing file and an empty list aren't two cases. An
// unreadable file is a third case and throws: callers act on emptiness, and none of them may act on a guess.
export const readLinks = async (): Promise<readonly HostLink[]> => (await readDeviceConfig()).links;

// Adds a sandbox, keeping the others; replaces rather than duplicates an existing one (a token rotation or
// re-enrollment). Keyed on the url, the link's one sandbox-chosen identity field.
export const upsertLink = async (link: HostLink): Promise<readonly HostLink[]> => {
    const updated = await updateDeviceConfig(
        (config) => ({
            ...config,
            links: [...config.links.filter((existing) => existing.sandboxUrl !== link.sandboxUrl), link],
        }),
        { recover: true },
    );
    return updated.links;
};

// The link a redeemed pairing made. The cached grant starts at nothing; the sandbox pushes real scopes within a second of
// connecting. Added to the list, not written over it, or connecting a second sandbox silently disconnects the first.
export const addLink = async (
    sandboxUrl: string,
    { id, token }: { readonly id: string; readonly token: string },
    pairToken: string,
): Promise<readonly HostLink[]> => await upsertLink({ sandboxUrl, id, token, scopes: deviceScopesOn(), pairedWith: sha256Hex(pairToken) });

// The link this very pairing already made here, if it did. A file that cannot be read holds none: adding a link sets it aside.
export const linkMadeBy = async (sandboxUrl: string, pairToken: string): Promise<HostLink | undefined> =>
    // said by the write that follows, which is what a reader of this goes on to
    (await readLinks().catch((): readonly HostLink[] => [])).find(
        (link) => link.sandboxUrl === sandboxUrl && link.pairedWith === sha256Hex(pairToken),
    );

// Forget one sandbox, or all of them. Returns what was actually dropped so the caller can say so by name.
export const removeLinks = async (sandboxUrl?: string): Promise<readonly HostLink[]> => {
    let dropped: readonly HostLink[] = [];
    await updateDeviceConfig((config) => {
        dropped = sandboxUrl === undefined ? config.links : config.links.filter((link) => link.sandboxUrl === sandboxUrl);
        return { ...config, links: sandboxUrl === undefined ? [] : config.links.filter((link) => link.sandboxUrl !== sandboxUrl) };
    });
    return dropped;
};

// Persists the scopes one sandbox just pushed, leaving other links alone. Rejects like every writer; the connection
// logs that and keeps the link, since the live grant is already enforcing in memory.
export const rememberScopes = async (sandboxUrl: string, scopes: DeviceScopes): Promise<void> => {
    await updateDeviceConfig((config) => {
        const at = config.links.findIndex((link) => link.sandboxUrl === sandboxUrl);
        // A push from a disconnected sandbox is dropped, not re-added, since its socket may just still be closing.
        const link = config.links[at];
        return link === undefined ? config : { ...config, links: config.links.with(at, { ...link, scopes }) };
    });
};
