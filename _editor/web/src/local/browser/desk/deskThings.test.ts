import type { LocalBrowserListed, LocalBrowserRoster } from "../../../app/environments/localHost";
import { deskRow, type DeskThing, deskThings, namedBy } from "./deskThings";

// The row under the assistant on Intentic OS's desktop: what stands in it, and what a name typed above it means.

const app = (name: string, running = false) => ({ key: `debian:${name.toLowerCase()}`, name, mark: { color: `#5c5543` }, running });
const OWN: LocalBrowserListed = { id: `own1`, name: `Office PC`, own: true, presence: `awake`, apps: [app(`Blender`), app(`Steam`, true)] };
const SHOP: LocalBrowserListed = { id: `shop`, name: `Shop`, pinned: true, presence: `awake`, apps: [app(`GIMP`), app(`Steam`)] };
const DOCS: LocalBrowserListed = { id: `docs`, name: `Docs` };
const DOWNLOADS = `file:///home/me/Downloads/`;
const SITES = [`https://mail.test/`, `https://news.test/`].map((url) => ({ url, name: new URL(url).host }));
const WORDS = {
    files: `Files`,
    downloads: `Downloads`,
    contacts: `Contacts`,
    settings: `Settings`,
    passwords: `Passwords`,
    getApps: `Get apps`,
    copyFrom: (name: string) => `Copy from ${name}`,
};
const thingsOf = (...sandboxes: LocalBrowserListed[]): readonly DeskThing[] => {
    const roster: LocalBrowserRoster = { signedIn: true, sandboxes, downloads: DOWNLOADS };
    return deskThings(roster, SITES, WORDS);
};
const names = (things: readonly DeskThing[]): readonly string[] => things.map(({ name }) => name);

it(`has this PC's apps, a pinned sandbox's after them, then its places, in an order that no app turns by starting`, () => {
    const folders = [{ path: `notes/2026`, pinned: true }, { path: `notes` }];
    expect(names(deskRow(thingsOf({ ...OWN, folders }, SHOP, DOCS), 12))).toEqual([
        `Blender`,
        `Steam`,
        `GIMP`,
        `Files`,
        `Downloads`,
        `Contacts`,
        `2026`,
    ]);
});

it(`gives way from its end where there is no room, and never the files or what was downloaded`, () => {
    const many = { ...OWN, apps: [`A1`, `B2`, `C3`, `D4`, `E5`, `F6`, `G7`, `H8`, `I9`].map((name) => app(name)) };
    // One place is that of the way to the rest.
    expect(names(deskRow(thingsOf(many), 40))).toEqual([`A1`, `B2`, `C3`, `D4`, `E5`, `F6`, `Files`, `Downloads`]);
    expect(names(deskRow(thingsOf(many), 5))).toEqual([`A1`, `B2`, `Files`, `Downloads`]);
});

it.each<[string, readonly LocalBrowserListed[], readonly string[]]>([
    [`no app yet`, [{ ...OWN, apps: [] }, DOCS], [`Get apps`, `Copy from Docs`, `Files`, `Downloads`, `Contacts`, `mail.test`, `news.test`]],
    [`its sandbox still being made`, [{ ...OWN, making: { share: 0.4 } }], [`Downloads`, `Settings`, `mail.test`, `news.test`]],
    [`nobody signed in`, [], [`Downloads`, `Settings`, `mail.test`, `news.test`]],
])(`has something to do on a PC with %s`, (_what, boxes, row) => {
    expect(names(deskRow(thingsOf(...boxes), 9))).toEqual(row);
});

it(`opens a thing where the + opens it`, () => {
    const at = new Map(thingsOf(OWN, DOCS).map(({ name, opens }) => [name, opens]));
    expect([`Steam`, `Files`, `Downloads`, `Settings`, `Docs`].map((name) => at.get(name))).toEqual([
        { kind: `page`, path: `/s/own1/floating/app?app=debian%3Asteam&name=Steam` },
        { kind: `page`, path: `/s/own1/floating/files` },
        { kind: `site`, url: DOWNLOADS },
        { kind: `settings` },
        { kind: `page`, path: `/?sandbox=docs` },
    ]);
});

it.each([
    [`steam`, `Steam`],
    [`  STE `, `Steam`],
    // What stands nowhere in the row is found all the same.
    [`sett`, `Settings`],
    [`docs`, `Docs`],
    // The whole of one name before the beginning of another.
    [`files`, `Files`],
    // A later word of a name.
    [`pc`, `Office PC`],
    // The beginning of anything, and of nothing.
    [`s`, undefined],
    [``, undefined],
    [`steam is slow today`, undefined],
])(`takes %p for the name of %p`, (typed, name) => {
    expect(namedBy(thingsOf(OWN, DOCS), typed)?.name).toBe(name);
});
