import { type CapabilityCatalogEntry, contributionEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEVICE_AWAY_DETAIL } from "@intentic/sandbox-contract/schemas/hosts";
import { deviceKinds, draftCard } from "./deviceKinds";

const tile = (id: string, kind: `device` | `phone` | `webext`): CapabilityCatalogEntry =>
    contributionEntry({
        id,
        kind,
        catalog: { name: id, description: id, category: `devices` },
        fields: [],
        skill: `skills/${id}/SKILL.md`,
    } as Parameters<typeof contributionEntry>[0]);
const WINDOWS = tile(`windows`, `device`);
const card = (id: string, detail: string | undefined, platform = `windows`): CapabilitySummary => ({
    id,
    kind: `device`,
    config: { platform },
    secrets: [],
    status: detail === undefined ? { state: `active` } : { state: `pending`, detail },
});
const UNPAIRED = `click Connect and run the one-liner on that device`;
const none = new Set<string>();

it(`offers the devices alone, computers first, and one it does not know last`, () => {
    const offered = [
        tile(`fridge`, `device`),
        tile(`wearos`, `phone`),
        tile(`chrome`, `webext`),
        tile(`linux`, `device`),
        tile(`android`, `phone`),
        WINDOWS,
    ];
    expect(deviceKinds(offered).map(({ id }) => id)).toEqual([`windows`, `linux`, `android`, `wearos`, `fridge`]);
});

it(`makes a card under the tile's own name, and the next free one beside those in use`, () => {
    expect(draftCard(WINDOWS, [], none)).toEqual({ id: `windows`, fresh: true });
    expect(draftCard(WINDOWS, [card(`windows`, undefined)], none)).toEqual({ id: `windows-2`, fresh: true });
});

it(`takes up the card an add left behind, and no card that is anybody's`, () => {
    expect(draftCard(WINDOWS, [card(`windows`, UNPAIRED)], none)).toEqual({ id: `windows`, fresh: false });
    // Named by its owner, paired and asleep, or another system's: none of them is a draft.
    expect(draftCard(WINDOWS, [card(`rog`, UNPAIRED)], none)).toEqual({ id: `windows`, fresh: true });
    expect(draftCard(WINDOWS, [card(`windows`, DEVICE_AWAY_DETAIL)], none)).toEqual({ id: `windows-2`, fresh: true });
    expect(draftCard(WINDOWS, [card(`windows`, UNPAIRED, `linux`)], none)).toEqual({ id: `windows-2`, fresh: true });
});

it(`gives a second computer a card of its own while the first one's command is still out`, () => {
    expect(draftCard(WINDOWS, [card(`windows`, UNPAIRED)], new Set([`windows`]))).toEqual({ id: `windows-2`, fresh: true });
    // Its card may not have been written yet.
    expect(draftCard(WINDOWS, [], new Set([`windows`]))).toEqual({ id: `windows-2`, fresh: true });
});
