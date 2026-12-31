import type { LocalBrowserAct, LocalBrowserBeside, LocalBrowserListed, LocalBrowserTab } from "../../../app/environments/localHost";
import { appBands } from "../newTab/tabApps";
import { sandboxPath } from "../sandboxPaths";
import { actOf, foundThings, isInFront, isKept, namedThings, type Opens, openSections, placeThings, stepOver, thingOfRow } from "./openThings";

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://${id}.test/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});
const GIMP = { key: `debian:gimp`, name: `GIMP`, mark: { color: `#5c5543` }, running: true };
const SHOP: LocalBrowserListed = { id: `shop`, name: `Shop`, pinned: true, presence: `awake`, apps: [GIMP] };
const DOCS: LocalBrowserListed = { id: `docs`, name: `Docs` };
const SITE = { name: `news.test`, url: `https://news.test/`, title: `News` };
const sectionsOf = (boxes: readonly LocalBrowserListed[]) => openSections(appBands(boxes), boxes, [SITE], () => undefined);

it(`lists the apps by whose they are, the sandboxes, and the sites, none of them empty`, () => {
    expect(sectionsOf([SHOP, DOCS]).map(({ kind, things }) => [kind, things.map(({ face }) => face.label)])).toEqual([
        [`apps`, [`GIMP`]],
        [`sandboxes`, [`Shop`, `Docs`]],
        [`sites`, [`news.test`]],
    ]);
    expect(sectionsOf([]).map(({ kind }) => kind)).toEqual([`sites`]);
    // One on its way cannot be opened.
    expect(sectionsOf([{ ...DOCS, own: true, making: {} }]).map(({ kind }) => kind)).toEqual([`sites`]);
});

it(`says of an app whose it is where it is found by name, and opens what the row named`, () => {
    const named = namedThings(sectionsOf([SHOP, DOCS]));
    expect(named.map(({ name, note }) => [name, note])).toEqual([
        [`GIMP`, `Shop`],
        [`Shop`, undefined],
        [`Docs`, undefined],
    ]);
    const byName = new Map(named.map(({ id, thing }) => [id, thing]));
    const [gimp] = named;
    expect(gimp && thingOfRow({ kind: `place`, id: `p`, fill: `GIMP`, place: gimp, name: [] }, byName)).toBe(gimp?.thing);
});

/* ---- The folders of the sandbox an Intentic OS PC came with ------------------------------------------------------- */

const FOLDERS = [{ path: `notes/2026`, pinned: true }, { path: `shop`, often: true }, { path: `shop/src` }] as const;
const OWN: LocalBrowserListed = { id: `own1`, name: `Office PC`, own: true, folders: FOLDERS, apps: [GIMP] };
const DOWNLOADS = `file:///home/me/Downloads/`;
const placesOf = (own: LocalBrowserListed) => placeThings(own, DOWNLOADS, { files: `Files`, downloads: `Downloads`, contacts: `Contacts` });

it(`has this PC's files over everything, then what was downloaded, the contacts, and the folders the person goes to`, () => {
    const sections = openSections(appBands([OWN]), [OWN], [], () => undefined, placesOf(OWN));
    expect(sections.map(({ kind }) => kind)).toEqual([`places`, `apps`, `sandboxes`]);
    expect(sections[0]?.things.map(({ face, opens }) => [face.label, opens])).toEqual([
        [`Files`, { kind: `page`, path: `/s/own1/floating/files` }],
        [`Downloads`, { kind: `site`, url: DOWNLOADS }],
        [`Contacts`, { kind: `page`, path: `/s/own1/floating/contacts` }],
        [`2026`, { kind: `page`, path: `/s/own1/floating/files/notes/2026` }],
        [`shop`, { kind: `page`, path: `/s/own1/floating/files/shop` }],
    ]);
    // More would push the apps off the panel; the rest are typed.
    const many = Array.from({ length: 9 }, (_, nth) => ({ path: `f${nth}`, pinned: true as const }));
    expect(placesOf({ ...OWN, folders: many })).toHaveLength(7);
});

it(`finds the contacts and every folder by name, says which one it is in, and holds back those nobody goes to`, () => {
    const named = namedThings([], foundThings(OWN, { files: `Files`, contacts: `Contacts` }));
    expect(named.map(({ name, note, aside }) => [name, note, aside])).toEqual([
        [`Files`, undefined, undefined],
        [`Contacts`, undefined, undefined],
        [`2026`, `notes`, undefined],
        [`shop`, undefined, undefined],
        [`src`, `shop`, true],
    ]);
});

it(`knows the tabs a sandbox's files and its contacts have from its own, whatever each is on`, () => {
    const files = tab(4, { drawn: `app`, sandbox: `own1`, url: `https://app.test/s/own1/floating/files/shop` });
    const contacts = tab(6, { drawn: `app`, sandbox: `own1`, url: `https://app.test/s/own1/floating/contacts/c-ada` });
    const [all, , people, notes] = placesOf(OWN).map(({ opens }) => opens);
    const own: Opens = { kind: `page`, path: sandboxPath(`own1`) };
    const shown = (...tabs: LocalBrowserTab[]) => [all, notes, people, own].map((opens) => opens !== undefined && isInFront(opens, tabs));
    expect([shown(files), shown(contacts), shown(tab(5, { drawn: `editor`, sandbox: `own1` }))]).toEqual([
        [true, true, false, false],
        [false, false, true, false],
        [false, false, false, true],
    ]);
    expect(shown({ ...files, sandbox: `own`, url: `https://app.test/s/own/floating/files` })).toEqual([false, false, false, false]);
});

const BESIDE = { by: 3, side: `right` } as const;
const SHOP_PAGE = { kind: `page`, path: sandboxPath(`shop`) } as const;
const NEWS = { kind: `site`, url: SITE.url } as const;

it.each<[string, Opens, LocalBrowserTab, LocalBrowserBeside | undefined, LocalBrowserAct]>([
    [`a site in a tab`, NEWS, tab(3), undefined, { do: `open`, url: SITE.url }],
    [`a site beside`, NEWS, tab(3), BESIDE, { do: `open`, url: SITE.url, beside: BESIDE }],
    [`a site in the new tab that waits for one`, NEWS, tab(3, { url: `` }), undefined, { do: `navigate`, id: 3, url: SITE.url }],
    [`a sandbox beside`, SHOP_PAGE, tab(3), BESIDE, { do: `sandbox`, path: SHOP_PAGE.path, beside: BESIDE }],
    [`a tab that is open`, { kind: `tab`, id: 8 }, tab(3), undefined, { do: `select`, id: 8 }],
    [`one beside`, { kind: `tab`, id: 8 }, tab(3), BESIDE, { do: `beside`, id: 8, by: 3, side: `right` }],
])(`asks the app for %s`, (_what, opens, front, beside, act) => {
    expect(actOf(opens, front, beside)).toEqual(act);
});

it(`keeps a new tab for what comes next, and knows what is on screen already`, () => {
    expect([isKept(tab(1, { url: `` })), isKept(tab(1)), isKept(undefined)]).toEqual([true, false, false]);
    const shown = [tab(1), tab(2, { drawn: `editor`, sandbox: `shop` })];
    expect([
        isInFront(SHOP_PAGE, shown),
        isInFront({ kind: `tab`, id: 1 }, shown),
        isInFront({ kind: `page`, path: sandboxPath(`docs`) }, shown),
    ]).toEqual([true, true, false]);
});

describe(`an arrow`, () => {
    // Three things over two lines, then two on one: 0 1 / 2 / 3 4.
    const step = (at: number, key: string): number => stepOver([3, 2], 2, at, key);

    it(`goes down and up a line in its column, or to the end of a shorter one`, () => {
        expect([step(0, `ArrowDown`), step(1, `ArrowDown`), step(2, `ArrowDown`), step(4, `ArrowUp`)]).toEqual([2, 2, 3, 2]);
    });

    it(`goes on past a line's end, and round from the last to the first`, () => {
        expect([step(1, `ArrowRight`), step(2, `ArrowLeft`), step(4, `ArrowRight`), step(0, `ArrowLeft`), step(4, `ArrowDown`)]).toEqual([
            2, 1, 0, 4, 1,
        ]);
    });

    it(`comes in at the near end, and goes nowhere in an empty list`, () => {
        expect([step(-1, `ArrowDown`), step(-1, `ArrowUp`), stepOver([], 2, -1, `ArrowDown`)]).toEqual([0, 4, -1]);
    });
});
