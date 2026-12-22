import { WORKSPACE_ROOT } from "@intentic/constants";
// Pins what a connection's row says beyond its stored config: the state a roster overrules, the facts only a live
// source knows (a machine's OS and its other doors, a browser's sites, a tunnel's address), and how the Connected
// slice orders the inventory it builds from them.
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry, type CapabilityCategory } from "@intentic/capability-catalog";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { NetdiskLink } from "@intentic/sandbox-contract/schemas/netdisk";
import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { WebExtSummary } from "@intentic/sandbox-contract/schemas/webext";
import type { CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    type ConnectionRow,
    type ConnectionSources,
    connectionRow,
    connectionRows,
    deviceConnectionRow,
    groupConnections,
    liveState,
    tileRowFacts,
} from "./connectionRows";
import { hostFacts, phoneFacts } from "./rowFacts";
import type { DeviceConnection } from "./deviceConnections";
import { type CatalogTile, catalogTiles } from "./slices";
import { entryIcon } from "../../../models/capabilities/tiles";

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
const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;
const VPN = catalogEntry(`vpn`);
const NETDISK = catalogEntry(`netdisk`);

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
const browser = (id: string, sites: number): WebExtSummary => ({
    id,
    platform: `chrome`,
    online: true,
    facts: {
        browser: `Chrome 141 on Windows`,
        tabs: 3,
        grants: Array.from({ length: sites }, (_, at) => ({ origin: `https://site${at}.example`, mode: `read` as const })),
        paused: false,
    },
});
const tunnel = (id: string, state: VpnLink[`state`]): VpnLink => ({
    id,
    provider: `wireguard`,
    state,
    address: `10.8.0.2`,
    routes: [`0.0.0.0/0`],
    dns: [],
    autoConnect: true,
});
const disk = (id: string): NetdiskLink => ({
    id,
    provider: `smb`,
    state: `mounted`,
    target: `//nas/share`,
    mountPoint: `${WORKSPACE_ROOT}/nas`,
    access: `readwrite`,
    writable: true,
    autoMount: true,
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

// One PC reached through two doors of one card: its Windows install and a WSL distro on it, each row naming the card.
const ONE_PC: Device[] = [
    { key: `omen`, label: `omen`, hostId: `omen`, card: `omen`, online: true, platform: `windows` },
    { key: `omen::wsl:arch`, label: `omen::wsl:arch`, hostId: `omen::wsl:arch`, card: `omen`, online: true, platform: `linux` },
];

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

describe(`a row's facts`, () => {
    it(`names a machine by the OS it reported, and the other doors onto the same PC`, () => {
        const pc = instance(`omen`, `device`, { platform: `windows`, purpose: `the desk PC` });

        expect(hostFacts(pc, sources({ hosts: [host(`omen`, `Windows 11 Pro`)], devices: ONE_PC }))).toBe(
            `Windows 11 Pro · one PC with omen::wsl:arch`,
        );
        // Never reported: the stored config is all there is to say.
        expect(hostFacts(pc, sources())).toBe(`the desk PC`);
    });

    it(`gives a tile's own rows what only a live source knows, by the tile's kind`, () => {
        const pc = instance(`omen`, `device`, { platform: `windows` });
        const own = instance(`chrome`, `webext`, { platform: `chrome`, purpose: `work profile` });
        const box = instance(`ops`, `ssh`, { host: `ops.acme.dev`, user: `ada` });

        expect(tileRowFacts(`device`, pc, sources({ hosts: [host(`omen`, `Windows 11 Pro`)] }))).toBe(`Windows 11 Pro`);
        expect(tileRowFacts(`webext`, own, sources({ browsers: [browser(`chrome`, 2)] }))).toBe(`Chrome 141 on Windows · 2 sites allowed`);
        expect(tileRowFacts(`webext`, own, sources({ browsers: [browser(`chrome`, 1)] }))).toBe(`Chrome 141 on Windows · 1 site allowed`);
        // A browser that never reported: its stored facts, as any other row.
        expect(tileRowFacts(`webext`, own, sources())).toBe(`work profile`);
        expect(tileRowFacts(`ssh`, box, sources())).toBe(`ops.acme.dev · ada`);
    });

    // The Connected slice and the tile's own list read one facts line: a browser said its sites on its tile but only its
    // stored config in the inventory until 2026-11-23.
    it(`says a browser's sites in the Connected slice, as its tile's own row does`, () => {
        const own = instance(`chrome`, `webext`, { platform: `chrome`, purpose: `work profile` });
        const live = sources({ browsers: [browser(`chrome`, 2)] });

        expect(connectionRow(tileOf(CHROME, [own]), own, live).detail).toBe(`Chrome 141 on Windows · 2 sites allowed`);
        expect(connectionRow(tileOf(CHROME, [own]), own, live).detail).toBe(tileRowFacts(`webext`, own, live));
    });
});

describe(`the Connected slice`, () => {
    it(`titles an unnamed connection by its tile and a named one by its own name`, () => {
        const unnamed = instance(`vpn`, `vpn`, { provider: `wireguard` });
        const named = instance(`office`, `vpn`, { provider: `wireguard`, server: `vpn.acme.dev` });
        const tile = tileOf(VPN, [unnamed, named]);

        expect(connectionRow(tile, unnamed, sources({ vpn: [tunnel(`vpn`, `connected`)] }))).toEqual({
            title: VPN.name,
            tile: undefined,
            about: VPN.description,
            entryId: `vpn`,
            id: `vpn`,
            logo: VPN.logo,
            icon: entryIcon(VPN),
            detail: `10.8.0.2 · all traffic`,
            state: `ready`,
            tone: `success`,
            note: undefined,
            code: undefined,
            category: `servers`,
            rank: 3,
            haystack: `vpn ${VPN.name.toLowerCase()} vpn 10.8.0.2 · all traffic`,
        });
        // A tunnel that is down says nothing live, so the stored facts stand.
        expect(connectionRow(tile, named, sources({ vpn: [tunnel(`office`, `disconnected`)] }))).toMatchObject({
            title: `office`,
            tile: VPN.name,
            detail: `vpn.acme.dev`,
        });
    });

    it(`states a mounted disk as the kernel has it`, () => {
        const nas = instance(`nas`, `netdisk`, { provider: `smb` });

        expect(connectionRow(tileOf(NETDISK, [nas]), nas, sources({ netdisk: [disk(`nas`)] })).detail).toBe(`/work/nas · read-write`);
    });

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

    it(`states a machine that only syncs on the tile that would connect it`, () => {
        const synced: DeviceConnection = {
            id: `device:rog`,
            entryId: `windows`,
            title: `rog`,
            detail: `Windows`,
            state: `live`,
            tone: `success`,
            rank: 3,
            note: `no command access`,
            machine: `rog`,
        };

        expect(deviceConnectionRow(tileOf(WINDOWS, []), synced)).toEqual({
            title: `rog`,
            tile: `Windows PC`,
            about: `Your Windows PC.`,
            entryId: `windows`,
            id: `device:rog`,
            logo: undefined,
            icon: entryIcon(WINDOWS),
            detail: `Windows`,
            state: `live`,
            tone: `success`,
            note: `no command access`,
            category: `devices`,
            rank: 3,
            haystack: `rog windows pc device windows`,
        });
    });

    it(`lists connections in the catalog's order, each tile's by name with the machines only syncing beside them`, () => {
        const pc = (id: string) => instance(id, `device`, { platform: `windows` });
        const synced = (entryId: string, machine: string): DeviceConnection => ({
            id: `device:${machine}`,
            entryId,
            title: machine,
            detail: ``,
            state: `live`,
            tone: `success`,
            rank: 3,
            note: `no command access`,
            machine,
        });

        const office = instance(`office`, `vpn`, { provider: `wireguard` });
        const tiles = [tileOf(WINDOWS, [pc(`pc10`), pc(`pc2`)]), tileOf(VPN, [office])];
        const rows = connectionRows(tiles, [synced(`windows`, `rog`), synced(`macos`, `air`)], sources());

        // A machine whose tile this sandbox lacks (macOS) has nowhere to stand.
        expect(rows.map((row) => row.id)).toEqual([`pc2`, `pc10`, `device:rog`, `office`]);
    });

    it(`leads with what needs attention, worst first, and keeps the rest under the catalog's headings`, () => {
        const row = (id: string, category: CapabilityCategory, rank: number): ConnectionRow => ({
            title: id,
            about: ``,
            entryId: id,
            id,
            icon: `bolt`,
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
    it(`names the phone and its Android, and says only what needs the owner: no wake yet, or paused on the phone`, () => {
        expect(phoneFacts(pixel, sources({ phones: [phone(`pixel`, `ready`)] }))).toBe(`Google Pixel 8 · Android 16`);
        expect(phoneFacts(pixel, sources({ phones: [phone(`pixel`, `register`)] }))).toBe(`Google Pixel 8 · Android 16 · wake not set up yet`);
        expect(phoneFacts(pixel, sources({ phones: [phone(`pixel`, `none`, true)] }))).toBe(
            `Google Pixel 8 · Android 16 · paused on the phone · answers only while its app is open`,
        );
        expect(tileRowFacts(`phone`, pixel, sources({ phones: [phone(`pixel`, `ready`)] }))).toBe(`Google Pixel 8 · Android 16`);
    });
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
