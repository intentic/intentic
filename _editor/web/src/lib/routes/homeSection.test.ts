import "@intentic/testing/dom";
import { page } from "@intentic/sandbox-contract/app-routes";
import { freshImport } from "@intentic/testing/bun";
import { chooseHomeSection, type HomeSection, homeSection, sameSection, sectionOfPage, sectionPageOf, showsSection } from "./homeSection";

// What Home shows of every sandbox, as it is kept on this device: one of a sandbox's sections by its page, and the pages
// that belong to it.

const KEY = `ui-home-section`;
const WORKSPACE = { id: `workspace`, page: { name: `workspace`, params: {} }, label: `Workspace`, icon: `file-tree` } as const satisfies HomeSection;
const CRM = {
    id: `crm`,
    page: { name: `extension`, params: { ext: `crm`, key: `main` } },
    label: `CRM`,
    monogram: `CR`,
} as const satisfies HomeSection;

// What a page loaded with this stored opens on.
const reopened = async (): Promise<HomeSection | undefined> =>
    (await freshImport<typeof import("./homeSection")>("./homeSection", import.meta.url)).homeSection.value;

beforeEach(() => localStorage.clear());

it(`is the section chosen after a reload, and the home conversation once that is chosen again`, async () => {
    chooseHomeSection(CRM);
    expect(await reopened()).toEqual(CRM);
    chooseHomeSection(undefined);
    expect([homeSection.value, await reopened()]).toEqual([undefined, undefined]);
});

it.each<[string, string, HomeSection | undefined]>([
    [`an older build's address of an extension`, JSON.stringify({ id: `crm`, to: `/ext/crm/main`, label: `CRM`, monogram: `CR` }), CRM],
    [
        `an older build's address of the Workspace`,
        JSON.stringify({ id: `workspace`, to: `/workspace`, label: `Workspace`, icon: `file-tree` }),
        WORKSPACE,
    ],
    [`text that is not JSON`, `workspace`, undefined],
    [`an address that is no page of a sandbox`, JSON.stringify({ id: `settings`, to: `/settings/appearance`, label: `Settings` }), undefined],
    [`a page that is no sandbox's`, JSON.stringify({ id: `account`, page: { name: `account`, params: {} }, label: `Settings` }), undefined],
])(`reads %s`, async (_what, raw, section) => {
    localStorage.setItem(KEY, raw);
    expect(await reopened()).toEqual(section);
});

it.each([
    [WORKSPACE, page.workspace(`src/a.ts`, { query: { agent: `cnv_1` }, hash: `L4` }), true],
    [WORKSPACE, page.sandboxSettings(`workspace`), false],
    [{ page: { name: `agents`, params: {} } } as const, page.agent(`cnv_1`), true],
    [{ page: { name: `extension`, params: { ext: `crm` } } } as const, page.extension(`crm`, `main`), true],
    [{ page: { name: `extension`, params: { ext: `crm` } } } as const, page.extension(`erp`, `main`), false],
])(`%o owns %o: %s`, (section, link, owns) => {
    expect(showsSection(section, link)).toBe(owns);
});

it(`tells two views of one extension apart, and finds a tile's page in either form of its address`, () => {
    expect(sameSection(CRM, { page: { name: `extension`, params: { ext: `crm`, key: `b` } } })).toBe(false);
    expect(sameSection(CRM, { page: sectionPageOf(`/ext/crm/main`)! })).toBe(true);
    expect(sectionPageOf(`/s/a1b2c3d4e5f6/browsers`)).toEqual({ name: `browsers`, params: {} });
    expect(sectionPageOf(`/settings`)).toBeUndefined();
});

it.each<[Parameters<typeof sectionOfPage>[0], ReturnType<typeof sectionOfPage>]>([
    [page.workspace(`src/a.ts`), { name: `workspace`, params: {} }],
    [page.agent(`cnv_1`), { name: `agents`, params: {} }],
    // What says which view it is stays.
    [page.extension(`crm`, `main`), { name: `extension`, params: { ext: `crm`, key: `main` } }],
    [page.sandboxSettings(`models`), { name: `sandboxSettings`, params: { tab: `models` } }],
    [page.account(`appearance`), undefined],
])(`%o belongs to the section %o`, (link, section) => {
    expect(sectionOfPage(link)).toEqual(section);
});
