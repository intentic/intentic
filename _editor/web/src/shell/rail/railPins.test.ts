import "@intentic/testing/dom";
import { homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { openAccountPartition, resetAccountPartitionForTests } from "../../app/storage/browserStorage";
import { useRailPins } from "./railPins";

// Pins the reader's overrule of the rail table: a toggle is visible to the rail immediately (localStorage isn't
// reactive) and survives a reload.

const KEY = `intentic.railPins.local`;

beforeEach(() => {
    localStorage.clear();
    resetAccountPartitionForTests();
});

it(`pins and unpins a route, and the ref moves with it`, () => {
    const pins = useRailPins();
    expect(pins.isPinned(`/ext/deployments/production`)).toBe(false);

    pins.toggle(`/ext/deployments/production`);
    expect([...pins.pinned.value]).toEqual([`/ext/deployments/production`]);
    expect(pins.isPinned(`/ext/deployments/production`)).toBe(true);

    pins.toggle(`/ext/deployments/production`);
    expect([...pins.pinned.value]).toEqual([]);
});

it(`pins one route of an extension without dragging its siblings on`, () => {
    // Pins are kept by route, not id: two Komodo connections share one view id but differ by route.
    const pins = useRailPins();
    pins.toggle(`/ext/deployments/staging`);

    expect(pins.isPinned(`/ext/deployments/staging`)).toBe(true);
    expect(pins.isPinned(`/ext/deployments/production`)).toBe(false);
});

it(`survives a reload, which is the whole reason it is written down`, () => {
    useRailPins().toggle(`/ext/drafts`);
    expect(JSON.parse(localStorage.getItem(KEY) ?? `[]`)).toEqual([`/ext/drafts`]);

    // A second composable instance is what the next page load looks like from here.
    expect(useRailPins().isPinned(`/ext/drafts`)).toBe(true);
});

it(`treats pins it cannot read as no pins, rather than as a broken rail`, () => {
    localStorage.setItem(KEY, `{ not json`);
    expect([...useRailPins().pinned.value]).toEqual([]);

    localStorage.setItem(KEY, JSON.stringify({ drafts: true }));
    expect([...useRailPins().pinned.value]).toEqual([]);
});

it(`keeps a tile's pin by its page, so a pin made inside the sandbox holds in Home's frame and one kept before frames still holds`, () => {
    const komodo = page.extension(`komodo`, `main`);
    localStorage.setItem(KEY, JSON.stringify([`/ext/komodo/main`]));
    const pins = useRailPins();
    expect(pins.isPinned(insidePath(`a1b2c3d4e5f6`, komodo))).toBe(true);
    expect(pins.isPinned(homePath(`a1b2c3d4e5f6`, komodo))).toBe(true);

    pins.toggle(insidePath(`a1b2c3d4e5f6`, komodo));
    expect(pins.isPinned(`/ext/komodo/main`)).toBe(false);
    pins.toggle(insidePath(`a1b2c3d4e5f6`, page.devices()));
    expect(JSON.parse(localStorage.getItem(KEY) ?? `[]`)).toEqual([`/devices`]);
});

it(`keeps a pin on the Approvals tile as a pin on Asks, the tile that took its place`, () => {
    localStorage.setItem(KEY, JSON.stringify([`/ext/approvals`]));
    expect([...useRailPins().pinned.value]).toEqual([`/ext/asks`]);
});

// (2026-12-23) Kept for the whole browser until then: a second account signing in saw, and changed, the first one's rail.
it(`are the signed-in account's own, and still there when it signs in again`, () => {
    localStorage.setItem(KEY, JSON.stringify([`/devices`]));
    openAccountPartition(`anna`);
    expect([...useRailPins().pinned.value]).toEqual([`/devices`]);
    openAccountPartition(`sam`);
    expect([...useRailPins().pinned.value]).toEqual([]);
    useRailPins().toggle(`/ext/drafts`);
    openAccountPartition(`anna`);
    expect([...useRailPins().pinned.value]).toEqual([`/devices`]);
});
