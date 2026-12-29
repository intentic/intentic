import type { LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { closedOf } from "../localTabs";
import { useSwitchable } from "../useSwitchable";
import { accountFaces, withAccount } from "./accountMark";

const marks = (...names: string[]): (string | undefined)[] => {
    const faces = accountFaces(names.map((name, at) => ({ id: at + 1, name, colour: at })));
    return names.map((_, at) => faces.get(at + 1)?.mark);
};

// The colour is no help to everybody, so no two have the same letters.
it.each([
    [[`Work`, `Shop`], [`W`, `S`]],
    [[`work`, `Webshop`], [`Wo`, `We`]],
    [
        [`Work`, `Workshop`, `Webshop`],
        [`W`, `Ws`, `We`],
    ],
    [[`Mia at work`, `Mia at home`], [`Mw`, `Mh`]],
    [[`Łucja`, `2nd`, `🎈`], [`Ł`, `2`, `?`]],
])(`tells %j apart by their letters`, (names, letters) => {
    expect(marks(...names)).toEqual(letters);
});

it(`has a colour of its own for each of the first six`, () => {
    const faces = accountFaces([0, 1, 2, 3, 4, 5].map((colour) => ({ id: colour + 1, name: `A${colour}`, colour })));
    expect(new Set([...faces.values()].map(({ hue }) => hue)).size).toBe(6);
});

const WORK = { name: `Work`, mark: `W`, hue: 255 };
it(`says a tab's account with where it is, and nothing of the usual one`, () => {
    const tab = { id: `1`, label: `Inbox`, note: `mail.test`, icon: `globe`, closable: true, pinned: false } as const;
    expect(withAccount(tab, WORK)).toMatchObject({ account: WORK, note: `mail.test · Work` });
    expect(withAccount({ ...tab, note: undefined }, WORK).note).toBe(`Work`);
    expect(withAccount(tab, undefined)).toBe(tab);
});

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://site${id}.test/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});

it(`names a closed tab with the account it comes back in`, () => {
    expect(closedOf(tab(1, { title: `Inbox`, account: 3 }), `Work`).title).toBe(`Inbox (Work)`);
    expect(closedOf(tab(1), `Work`).title).toBe(`site1.test (Work)`);
    expect(closedOf(tab(1, { title: `Inbox` })).title).toBe(`Inbox`);
});

it(`offers to go to the open pages of the account in front, and of no other`, async () => {
    const tabs = [tab(1), tab(2, { account: 3 }), tab(3, { account: 3 }), tab(4)];
    let active = 1;
    const state = (): LocalBrowserState => ({ tabs, active, laid: [], closed: [] });
    const { switchable, look } = useSwitchable({ elsewhere: async () => [tab(8, { account: 3 }), tab(9)] }, state);
    await look();
    expect(switchable.value.map(({ pageId }) => pageId)).toEqual([`4`, `9`]);
    active = 2;
    const other = useSwitchable({ elsewhere: async () => [tab(8, { account: 3 }), tab(9)] }, state);
    await other.look();
    expect(other.switchable.value.map(({ pageId }) => pageId)).toEqual([`3`, `8`]);
});
