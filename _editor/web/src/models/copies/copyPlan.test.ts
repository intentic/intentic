import type { CopyItem, CopyItemKind } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import {
    arrivesSignedOut,
    askedPicks,
    copyGroups,
    type CopyTree,
    keptPicks,
    matching,
    nothingToCopy,
    planStale,
    pressAll,
    pressItem,
    recommendedPicks,
    roomOf,
    staysBehind,
    tallyOf,
    tickOf,
    tickOfAll,
} from "./copyPlan";

const item = (kind: CopyItemKind, name: string, more: Partial<CopyItem> = {}): CopyItem => ({
    id: `${kind}:${name}`,
    kind,
    label: name,
    bytes: 10,
    credentials: false,
    state: `new`,
    recommended: true,
    signInAgain: false,
    expandable: false,
    ...more,
});

const DOCUMENTS = item(`files`, `Documents`, { expandable: true, bytes: 100 });
const TAXES = item(`files`, `Documents/Taxes`, { expandable: true, bytes: 60 });
const LEASE = item(`files`, `Documents/lease.pdf`, { bytes: 40 });
const Y2025 = item(`files`, `Documents/Taxes/2025`, { bytes: 25 });
const Y2026 = item(`files`, `Documents/Taxes/2026`, { bytes: 35 });
const TREE: CopyTree = new Map([
    [DOCUMENTS.id, [TAXES, LEASE]],
    [TAXES.id, [Y2025, Y2026]],
]);
const FLAT: CopyTree = new Map();

describe(`the groups`, () => {
    it(`puts every kind in one group, new things before different ones, and draws no empty group`, () => {
        const groups = copyGroups([
            item(`conversations`, `all`),
            item(`secret`, `KEY`, { state: `changed` }),
            item(`browser`, `mine`),
            item(`app`, `zoom`),
            item(`app`, `discord`),
            item(`app`, `steam`, { state: `blocked` }),
        ]);
        expect(groups.map((group) => group.id)).toEqual([`apps`, `accounts`, `conversations`]);
        expect(groups[0]?.fresh.map((each) => each.label)).toEqual([`discord`, `zoom`]);
        expect(groups[0]?.blocked).toHaveLength(1);
        expect(groups[1]?.changed.map((each) => each.label)).toEqual([`KEY`]);
    });

    it(`has nothing to copy once all is the same or cannot come`, () => {
        expect(nothingToCopy([item(`app`, `a`, { state: `same` }), item(`app`, `b`, { state: `blocked` })])).toBe(true);
        expect(nothingToCopy([item(`app`, `a`, { state: `changed` })])).toBe(false);
    });
});

describe(`what is ticked`, () => {
    it(`starts with everything recommended that is not here, never with a replacement`, () => {
        const items = [
            item(`app`, `a`),
            item(`files`, `public`, { recommended: false }),
            item(`repo`, `r`, { state: `changed` }),
            item(`app`, `s`, { state: `same` }),
        ];
        expect([...recommendedPicks(items)]).toEqual([`app:a`]);
    });

    it(`finds what an address asks for by its id, or by its name in that kind`, () => {
        const items = [item(`app`, `com.discordapp.Discord`, { label: `Discord` }), item(`files`, `Discord`, { label: `Discord` })];
        expect(askedPicks([`app:com.discordapp.Discord`], items)).toEqual([items[0]!]);
        expect(askedPicks([`app:discord`], items)).toEqual([items[0]!]);
        expect(askedPicks([`app:slack`], items)).toEqual([]);
    });

    it(`ticks a folder with all that is in it, and shows its parts ticked`, () => {
        const picks = pressItem(DOCUMENTS, new Set([LEASE.id]), TREE, [DOCUMENTS]);
        expect([...picks]).toEqual([DOCUMENTS.id]);
        expect(tickOf(Y2026.id, picks, TREE)).toBe(`on`);
    });

    it(`unticking one part of a ticked folder leaves the others, on every level between`, () => {
        const picks = pressItem(Y2025, new Set([DOCUMENTS.id]), TREE, [DOCUMENTS]);
        expect([...picks].toSorted()).toEqual([Y2026.id, LEASE.id].toSorted());
        expect(tickOf(DOCUMENTS.id, picks, TREE)).toBe(`some`);
        expect(tickOf(TAXES.id, picks, TREE)).toBe(`some`);
    });

    it(`ticking the last part ticks the folder again, up to the top`, () => {
        const picks = pressItem(Y2025, new Set([Y2026.id, LEASE.id]), TREE, [DOCUMENTS]);
        expect([...picks]).toEqual([DOCUMENTS.id]);
    });

    it(`never turns the parts of a folder that is here and different into replacing the whole of it`, () => {
        const changed = { ...DOCUMENTS, state: `changed` as const };
        const picks = pressItem(TAXES, new Set([LEASE.id]), TREE, [changed]);
        expect(picks.has(changed.id)).toBe(false);
        expect(picks).toEqual(new Set([LEASE.id, TAXES.id]));
    });

    it(`ignores a press on what cannot be copied`, () => {
        const blocked = item(`app`, `steam`, { state: `blocked` });
        const picks = new Set<string>();
        expect(pressItem(blocked, picks, FLAT, [blocked])).toBe(picks);
    });

    it(`takes a whole group with one press, and gives it back with the next`, () => {
        const items = [item(`repo`, `a`), item(`repo`, `b`), DOCUMENTS];
        const some = new Set([LEASE.id]);
        expect(tickOfAll(items, some, TREE)).toBe(`some`);
        const all = pressAll(items, some, TREE);
        expect(all).toEqual(new Set(items.map((each) => each.id)));
        expect(tickOfAll(items, all, TREE)).toBe(`on`);
        expect(pressAll(items, all, TREE).size).toBe(0);
    });

    it(`keeps the ticks across a list read again, less what is no longer there to copy`, () => {
        const before = new Set([`app:a`, `app:b`, LEASE.id, `app:gone`]);
        const kept = keptPicks(before, [item(`app`, `a`), item(`app`, `b`, { state: `same` }), DOCUMENTS], TREE);
        expect(kept).toEqual(new Set([`app:a`, LEASE.id]));
    });
});

describe(`sign-ins and keys`, () => {
    const discord = item(`app`, `discord`, { credentials: true });
    const key = item(`secret`, `KEY`, { credentials: true });

    it(`leaves behind what is nothing without them, and signs the rest out`, () => {
        expect(staysBehind(key, false)).toBe(true);
        expect(staysBehind(discord, false)).toBe(false);
        expect(arrivesSignedOut(discord, false)).toBe(true);
        expect(staysBehind(key, true)).toBe(false);
        expect(arrivesSignedOut(item(`app`, `gimp`), false)).toBe(false);
    });

    it(`counts only what goes, and says how many stay`, () => {
        const items = [discord, key, item(`browser`, `mine`, { credentials: true })];
        const all = recommendedPicks(items);
        expect(tallyOf(items, all, FLAT, true)).toMatchObject({ bytes: 30, behind: 0, holdsCredentials: true });
        const without = tallyOf(items, all, FLAT, false);
        expect(without.items).toEqual([discord]);
        expect(without.behind).toBe(2);
    });
});

describe(`how big, and whether it fits`, () => {
    it(`adds up the ticked things and the ticked parts of folders, and knows when a size is still missing`, () => {
        const items = [DOCUMENTS, item(`repo`, `r`, { bytes: undefined, state: `changed` })];
        expect(tallyOf(items, new Set([Y2025.id]), TREE, true)).toMatchObject({ bytes: 25, sized: true, replacing: 0 });
        expect(tallyOf(items, new Set([Y2025.id, `repo:r`]), TREE, true)).toMatchObject({ bytes: 25, sized: false, replacing: 1 });
    });

    const tally = (...sizes: number[]) => {
        const items = sizes.map((bytes, at) => item(`repo`, `r${at}`, { bytes }));
        return tallyOf(items, recommendedPicks(items), FLAT, true);
    };

    it(`offers to leave out the one thing that costs least and is enough`, () => {
        const room = roomOf(tally(50, 30, 20), 75);
        expect(room?.short).toBe(25);
        expect(room?.leaveOut.map((each) => each.bytes)).toEqual([30]);
    });

    it(`offers the largest few when no one thing is enough`, () => {
        expect(roomOf(tally(50, 30, 20, 10), 5)?.leaveOut.map((each) => each.bytes)).toEqual([50, 30, 20]);
    });

    it(`says nothing while it fits, or while the disk does not say`, () => {
        expect(roomOf(tally(50), 50)).toBeUndefined();
        expect(roomOf(tally(50), undefined)).toBeUndefined();
    });
});

describe(`finding one of many`, () => {
    it(`finds by any words of the name and what stands beside it`, () => {
        const items = [
            item(`repo`, `bakery-site`, { detail: `main` }),
            item(`browser`, `shop`, { label: `Shop on Instagram`, detail: `instagram.com` }),
        ];
        expect(matching(items, `insta shop`)).toEqual([items[1]!]);
        expect(matching(items, ``)).toBe(items);
        expect(matching(items, `nothing`)).toEqual([]);
    });
});

describe(`a list read a while ago`, () => {
    const plan = { readAt: 1_000_000, expiresAt: 1_000_000 + 3_600_000 };
    it(`is read again past its offer, after a copy, or once it has stood`, () => {
        expect(planStale(plan, 1_060_000)).toBe(false);
        expect(planStale(plan, 1_060_000, 1_030_000)).toBe(true);
        expect(planStale(plan, 1_000_000 + 11 * 60_000)).toBe(true);
        expect(planStale({ ...plan, expiresAt: 1_050_000 }, 1_060_000)).toBe(true);
    });
});
