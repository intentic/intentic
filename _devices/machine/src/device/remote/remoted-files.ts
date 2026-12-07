import { dirname, join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { queueOnFile, readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { writeSecretFile } from "@intentic/local-agent";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { type RemoteAllow, RemoteAllowSchema } from "@intentic/sandbox-contract/schemas/device-remote";
import { z } from "zod";
import { baseDir } from "../../config.js";

/* WHAT THE AGENT AND intentic-remoted SAY TO EACH OTHER THROUGH FILES (2026-11-20). The agent writes `remoted.json`,
   which remoted re-reads the moment it is renamed into place (a watch on its folder; every 500 ms only where none can be made): one uplink per link, what each allows (people's three switches, the
   sandbox's two hearing ones and its camera one), the person's pause, and the
   moment before which every person is dropped. remoted answers with a status line on its stdout whenever anything in it
   changes, which the agent keeps as `remoted-status.json` for `intentic-machine remote status`. Both live beside the
   agent's own state; the config holds the uplinks' secrets, so it is written 0600, whole, by rename. */

export const remotedConfigPath = join(baseDir, "remoted.json");
export const remotedStatusPath = join(baseDir, "remoted-status.json");

// One link's uplink as remoted reads it. `id` is the link's key here (its sandbox URL); `url` is where that sandbox's
// daemon answers, resolved as the link's own socket resolves it (loopback when the sandbox runs on this machine).
// `generation` grows on every remoteStart, which is what makes remoted dial again an uplink the sandbox withdrew.
// `iceServers` are the sandbox's STUN servers (`stun:host:port`) remoted gathers its screens' outside address from;
// left out when the sandbox sent none, and remoted then offers its host candidates alone.
const UplinkSchema = z.object({
    id: z.string().min(1),
    url: z.string().min(1),
    device: z.string().min(1),
    uplinkToken: z.string().min(1),
    mediaKey: z.string().min(1),
    allow: RemoteAllowSchema,
    generation: z.int().nonnegative(),
    iceServers: z.array(z.string()).optional(),
});
export type RemotedUplink = z.infer<typeof UplinkSchema>;

// `paused` mirrors the person's pause (device/indicator.ts, the `paused` file): people's input is refused while it holds.
// `notBefore` (ms since the epoch) drops every person connected before it and refuses every token minted before it:
// `intentic-machine remote end`.
const ConfigSchema = z.object({
    paused: z.boolean(),
    notBefore: z.number().nonnegative(),
    uplinks: z.array(UplinkSchema),
});
export type RemotedConfig = z.infer<typeof ConfigSchema>;

export const EMPTY_REMOTED_CONFIG: RemotedConfig = { paused: false, notBefore: 0, uplinks: [] };

// What people may do over a link's uplink: its three switches, read as `on` or not, so a grant cached before the
// switches existed reads as all off. (2026-12-01) And what the link's sandbox may hear (schemas/device-audio.ts): its
// two hearing switches, which remoted enforces on `/audio/stream` the same way. (2026-12-02) And whether it may see
// through this computer's cameras (schemas/device-camera.ts), which remoted enforces on every `/camera` route but the list.
// Pure.
export const allowFrom = (
    scopes: Partial<Pick<DeviceScopes, "remoteView" | "remoteControl" | "remoteTerminal" | "hearOutput" | "hearMic" | "seeCamera">>,
): RemoteAllow => ({
    view: scopes.remoteView === "on",
    control: scopes.remoteControl === "on",
    terminal: scopes.remoteTerminal === "on",
    hearOutput: scopes.hearOutput === "on",
    hearMic: scopes.hearMic === "on",
    seeCamera: scopes.seeCamera === "on",
});

// Whether a link's uplink is worth holding: a sandbox that may only hear this computer, or only see through its cameras,
// needs remoted as much as people do.
export const allowsAnything = (allow: RemoteAllow): boolean =>
    allow.view || allow.control || allow.terminal || allow.hearOutput === true || allow.hearMic === true || allow.seeCamera === true;

// An allow written before the hearing or camera switches says nothing of them, which is off.
const sameAllow = (a: RemoteAllow, b: RemoteAllow): boolean =>
    a.view === b.view &&
    a.control === b.control &&
    a.terminal === b.terminal &&
    (a.hearOutput ?? false) === (b.hearOutput ?? false) &&
    (a.hearMic ?? false) === (b.hearMic ?? false) &&
    (a.seeCamera ?? false) === (b.seeCamera ?? false);

// The config with this uplink in place of any other of its id. Pure.
export const withUplink = (config: RemotedConfig, uplink: RemotedUplink): RemotedConfig => ({
    ...config,
    uplinks: [...config.uplinks.filter((held) => held.id !== uplink.id), uplink],
});

// The config without the uplinks of these ids. Pure.
export const withoutUplinks = (config: RemotedConfig, ids: ReadonlySet<string>): RemotedConfig => ({
    ...config,
    uplinks: config.uplinks.filter((held) => !ids.has(held.id)),
});

// A link's switches applied to its uplink: what it allows rewritten, or the uplink dropped once it allows nothing.
// Answers the same object when nothing changes, so a caller can skip the write. Pure.
export const withAllow = (config: RemotedConfig, id: string, allow: RemoteAllow): RemotedConfig => {
    const held = config.uplinks.find((uplink) => uplink.id === id);
    if (held === undefined || sameAllow(held.allow, allow)) {
        return config;
    }
    return allowsAnything(allow) ? withUplink(config, { ...held, allow }) : withoutUplinks(config, new Set([id]));
};

// A config file this agent cannot read is no config: the next remoteStart writes a whole one.
export const readRemotedConfig = async (path: string = remotedConfigPath): Promise<RemotedConfig | undefined> => {
    const text = await readTextIfExists(path);
    return text === undefined ? undefined : parseJsonWith(text, ConfigSchema);
};

// Read, changed and written back whole under one queue, so the supervisor's writes never interleave; `remote end` from
// another process writes the same way, and the last rename wins. Answers what was written.
export const updateRemotedConfig = async (
    change: (config: RemotedConfig) => RemotedConfig,
    path: string = remotedConfigPath,
): Promise<RemotedConfig> =>
    await queueOnFile(path, async () => {
        const before = (await readRemotedConfig(path)) ?? EMPTY_REMOTED_CONFIG;
        const after = change(before);
        if (after !== before) {
            await writeSecretFile(path, dirname(path), `${JSON.stringify(after, undefined, 2)}\n`);
        }
        return after;
    });

// --- what remoted says ----------------------------------------------------------------------------------------------

// Loose throughout: a newer remoted adds fields and states, and a line that still says what this agent reads is read.
const UplinkStatusSchema = z.looseObject({
    id: z.string(),
    // connecting | up | down (dropped, redialling) | withdrawn (the sandbox closed it, 4003) | refused (401/403)
    state: z.string(),
    // The config's generation this state is of; absent from no remoted that ships, read as unknown.
    generation: z.number().optional(),
    since: z.number(),
    error: z.string().optional(),
});
const PersonSchema = z.looseObject({
    uplink: z.string(),
    // terminal | view | control
    kind: z.string(),
    session: z.string(),
    readOnly: z.boolean().optional(),
    since: z.number(),
});
const MonitorSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
    scale: z.number(),
    primary: z.boolean(),
});
// (2026-12-01) One capture of this computer's sound a sandbox is hearing (remoted's src/audio): the source (`output`,
// `mic`, `app:<pid>`), its label in the computer's words, and every stream reading it, by uplink (the link's sandbox URL).
const ListeningSchema = z.looseObject({
    source: z.string(),
    label: z.string(),
    since: z.number(),
    readers: z.array(z.looseObject({ uplink: z.string(), since: z.number() })),
});
// (2026-12-02) One of this computer's cameras a sandbox is watching (remoted's src/camera): the camera's id there, its
// label in the computer's words, and every stream or snapshot reading it, by uplink (the link's sandbox URL).
const WatchingSchema = z.looseObject({
    camera: z.string(),
    label: z.string(),
    since: z.number(),
    readers: z.array(z.looseObject({ uplink: z.string(), since: z.number() })),
});
const StatusSchema = z.looseObject({
    type: z.literal("status"),
    version: z.string(),
    pid: z.number(),
    uplinks: z.array(UplinkStatusSchema),
    people: z.array(PersonSchema),
    terminals: z.number(),
    environments: z.array(z.string()),
    monitors: z.array(MonitorSchema),
    // Absent from a remoted before hearing, which hears nothing.
    listening: z.array(ListeningSchema).optional(),
    // Absent from a remoted before cameras, which watches nothing.
    watching: z.array(WatchingSchema).optional(),
});
export type RemotedStatus = z.infer<typeof StatusSchema>;
export type RemotedPerson = RemotedStatus["people"][number];
export type RemotedListening = NonNullable<RemotedStatus["listening"]>[number];
export type RemotedWatching = NonNullable<RemotedStatus["watching"]>[number];

// One stdout line of remoted's as its status, or undefined for anything else: a line that is not JSON, or another type.
export const parseStatusLine = (line: string): RemotedStatus | undefined => {
    const trimmed = line.trim();
    return trimmed.startsWith("{") ? parseJsonWith(trimmed, StatusSchema) : undefined;
};

// The latest status, for `remote status`. Best-effort: a status that could not be written costs that command its answer.
export const writeRemotedStatus = async (status: RemotedStatus, path: string = remotedStatusPath): Promise<void> => {
    // allow(silent-catch): the file is a courtesy to another process; the supervisor holds the status itself
    await writeFileAtomic(path, `${JSON.stringify(status)}\n`, 0o600).catch(() => undefined);
};

export const readRemotedStatus = async (path: string = remotedStatusPath): Promise<RemotedStatus | undefined> => {
    const text = await readTextIfExists(path);
    return text === undefined ? undefined : parseStatusLine(text);
};
