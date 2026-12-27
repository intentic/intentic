// Pins what a connection's row says beyond its stored config: the state a roster overrules, the facts only a live
// source knows (a machine's OS and its other doors, a browser's sites, a tunnel's address), and how the Connected
// slice orders the inventory it builds from them.
import type { CapabilityCatalogEntry, CapabilityCategory } from "@intentic/capability-catalog";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { NetdiskLink } from "@intentic/sandbox-contract/schemas/netdisk";
import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { WebExtSummary } from "@intentic/sandbox-contract/schemas/webext";
import type { CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ConnectionRow, type ConnectionSources, connectionRow, groupConnections, liveState } from "./connectionRows";
import { type CatalogTile, catalogTiles } from "./slices";

const NOW = 1_700_000_000_000;

// A device tile and a browser tile as their extensions contribute them; the tunnel and disk tiles are the static ones.
const WINDOWS: CapabilityCatalogEntry = {
    id: `windows`,
    name: `Windows PC`,
    kind: `device`,
    category: `devices`,
    description: `Your Windows PC.`,
    fields: [{ key: `platform`, label: ``, value: `windows` }],
};
const CHROME: CapabilityCatalogEntry = {
    id: `chrome`,
    name: `Chrome`,
    kind: `webext`,
    category: `devices`,
    description: `Your own Chrome.`,
    fields: [{ key: `platform`, label: ``, value: `chrome` }],
};

const instance = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>, status: CapabilityStatus = { state: `active` }) =>
    ({ id, kind, status, config, secrets: [] }) satisfies CapabilitySummary;

const host = (id: string, os: string | undefined, online = true): HostSummary => ({
    id,
    platform: `windows`,
    environments: [{ key: `native`, online }],
    online,
    lastSeen: NOW,
    ...(os === undefined ? {} : { facts: { os, arch: `x64`, shell: `pwsh`, home: `C:\\Users\\ada`, roots: [] } }),
});

const phone = (id: string, wake: PhoneSummary[`wake`], paused = false): PhoneSummary => ({
    id,
    platform: `android`,
    online: false,
    lastSeen: NOW,
    wake,
    facts: {
        device: `Google Pixel 8`,
        android: `16`,
        sdk: 36,
        build: `direct`,
        paused,
        access: { accessibility: true, notifications: false, screenCapture: `accessibility` },
        folders: [],
        apps: [],
    },
});

interface Live {
    readonly hosts?: readonly HostSummary[];
    readonly browsers?: readonly WebExtSummary[];
    readonly phones?: readonly PhoneSummary[];
    readonly vpn?: readonly VpnLink[];
    readonly netdisk?: readonly NetdiskLink[];
    readonly devices?: readonly Device[];
}
const sources = (live: Live = {}): ConnectionSources => ({
    host: (id) => live.hosts?.find((candidate) => candidate.id === id),
    browser: (id) => live.browsers?.find((candidate) => candidate.id === id),
    phone: (id) => live.phones?.find((candidate) => candidate.id === id),
    vpn: live.vpn ?? [],
    netdisk: live.netdisk ?? [],
    devices: live.devices ?? [],
});
const tileOf = (entry: CapabilityCatalogEntry, instances: readonly CapabilitySummary[]): CatalogTile =>
    catalogTiles([entry], instances, () => undefined)[0]!;

describe(`a connection's state`, () => {
    it(`reads a connected machine's liveness off the machine roster`, () => {
        const pc = instance(`omen`, `device`, { platform: `windows` });

        expect(liveState(WINDOWS, pc, sources({ hosts: [host(`omen`, undefined)] })).label).toBe(`online`);
        expect(liveState(WINDOWS, pc, sources({ hosts: [host(`omen`, undefined, false)] })).label).toBe(`offline`);
        // Not in the roster at all yet: asleep, not broken.
        expect(liveState(WINDOWS, pc, sources()).label).toBe(`offline`);
    });

    it(`reads a PC whose Windows side is down and whose distro answers as partly connected, saying so under the row`, () => {
        const pc = instance(`omen`, `device`, { platform: `windows` }, { state: `pending`, detail: `the device is offline` });
        const partly: HostSummary = {
            ...host(`omen`, undefined, false),
            environments: [
                { key: `native`, online: false },
                { key: `wsl:arch`, online: true },
            ],
        };
        expect(liveState(WINDOWS, pc, sources({ hosts: [partly] })).label).toBe(`partly connected`);
        const row = connectionRow(tileOf(WINDOWS, [pc]), pc, sources({ hosts: [partly] }));
        expect(row).toMatchObject({ state: `partly connected`, tone: `warning`, note: `its Windows side is offline; WSL arch still answers` });
    });

    it(`reads a browser by its own status, whatever the machine roster says about the same id`, () => {
        const own = instance(`chrome`, `webext`, { platform: `chrome` });

        expect(liveState(CHROME, own, sources({ hosts: [host(`chrome`, undefined, false)] })).label).toBe(`ready`);
    });
});

describe(`the Connected slice`, () => {
    it(`carries the daemon's own sentence and code only while something is outstanding`, () => {
        const stuck = instance(`pc`, `device`, { platform: `windows` }, { state: `pending`, detail: `run the one-liner`, code: `ABCD-1234` });
        const broken = instance(`pc2`, `device`, { platform: `windows` }, { state: `error`, detail: `refused`, code: `E1` });
        const idle = instance(`pc3`, `device`, { platform: `windows` }, { state: `inactive`, detail: `switched off`, code: `OFF` });
        const tile = tileOf(WINDOWS, [stuck, broken, idle]);

        expect(connectionRow(tile, stuck, sources())).toMatchObject({
            state: `needs pairing`,
            rank: 1,
            note: `run the one-liner`,
            code: `ABCD-1234`,
        });
        expect(connectionRow(tile, broken, sources())).toMatchObject({ state: `error`, rank: 0, note: `refused`, tell: `refused`, code: `E1` });
        expect(connectionRow(tile, idle, sources())).toMatchObject({ state: `off`, rank: 2, note: undefined, code: undefined });
    });

    it(`leads with what needs attention, worst first, and keeps the rest under the catalog's headings`, () => {
        const row = (id: string, category: CapabilityCategory, rank: number): ConnectionRow => ({
            title: id,
            about: ``,
            entryId: id,
            id,
            mark: { icon: `bolt` },
            detail: ``,
            state: ``,
            tone: `neutral`,
            category,
            rank,
            haystack: id,
        });
        const ids = (rows: readonly ConnectionRow[]) =>
            groupConnections(rows).map((group) => [group.label, group.attention, group.rows.map((entry) => entry.id)]);

        // Signed out in one category and broken in another: both leave it. Asleep (rank 2) is no errand, so it stays put.
        expect(
            ids([row(`pc`, `devices`, 2), row(`mac`, `devices`, 1), row(`b`, `servers`, 3), row(`z`, `servers`, 0), row(`a`, `servers`, 3)]),
        ).toEqual([
            [`Needs attention`, true, [`z`, `mac`]],
            [`Your devices`, false, [`pc`]],
            [`Servers`, false, [`b`, `a`]],
        ]);
        expect(ids([row(`a`, `servers`, 3)])).toEqual([[`Servers`, false, [`a`]]]);
    });
});

describe(`a phone's row`, () => {
    const pixel = instance(`pixel`, `phone`, { platform: `android` });
    it(`takes its online answer from the phone roster, not the machines'`, () => {
        const ANDROID: CapabilityCatalogEntry = {
            id: `android`,
            name: `Android phone`,
            kind: `phone`,
            category: `devices`,
            description: `Your own Android phone.`,
            fields: [{ key: `platform`, label: ``, value: `android` }],
        };
        const awake = { ...phone(`pixel`, `ready`), online: true };
        expect(liveState(ANDROID, pixel, sources({ phones: [awake], hosts: [host(`pixel`, undefined, false)] })).tone).toBe(
            liveState(ANDROID, pixel, sources({ phones: [awake] })).tone,
        );
    });
});
