import { fillPattern, matchPattern } from "./patterns.js";
import { page, type PageLink, type PageName } from "./app-pages.js";
import { floatingPath, homePath, insidePath, localPath, parseAppPath, parseFloatingPath, topPath } from "./paths.js";
import { legacyPathOf, legacySandbox, legacyTarget } from "./legacy.js";

/* Every address the editor answers is made here and read back here, so these pin the scheme itself: what an address
   says about its frame, its sandbox and its page, and what the addresses from before frames still mean. */

const SB = `3f2a9c1b4d5e`;

// One of every page, by name, so a page added later is asked for here too.
const EVERY: Readonly<Record<PageName, PageLink>> = {
    assistant: page.assistant(),
    chat: page.chat(),
    agents: page.agents(),
    agent: page.agent(`c1`),
    agentPage: page.agentPage(`c1`, `p9`),
    need: page.need(`n1`),
    boardCard: page.boardCard(`ask:ext/a b`),
    workspace: page.workspace(`docs/a b.md`),
    browsers: page.browsers(`app:shop/web`),
    devices: page.devices(),
    phones: page.phones(`pixel`),
    contacts: page.contacts(`sam`),
    capabilities: page.capabilities(`github`),
    extension: page.extension(`e-urzad`, `office-ed`),
    sandboxSettings: page.sandboxSettings(`models`),
    terminal: page.terminal(),
    menu: page.menu(),
    account: page.account(`appearance`),
    deletedSandboxes: page.deletedSandboxes(),
};
const LINKS = [...Object.entries(EVERY), [`workspace's root`, page.workspace()], [`phones with none named`, page.phones()]] as const;

describe(`the grammar of a pattern`, () => {
    it.each([
        [`agents/:id`, { id: `a b/c` }, `agents/a%20b%2Fc`],
        // A file's slashes stay slashes, and an empty optional tail is dropped.
        [`workspace/:path(.*)*`, { path: `src/a b.ts` }, `workspace/src/a%20b.ts`],
        [`workspace/:path(.*)*`, {}, `workspace`],
        [`floating/:panel(chat|terminal)`, { panel: `chat` }, `floating/chat`],
    ])(`writes and reads %s with %o`, (pattern, params, path) => {
        expect(fillPattern(pattern, params)).toBe(path);
        expect(matchPattern(pattern, `/${path}`)).toEqual(params);
    });

    it(`refuses a link that leaves out what its page needs, and a value an alternation does not name`, () => {
        expect(() => fillPattern(`agents/:id`, {})).toThrow(/:id/);
        expect(matchPattern(`floating/:panel(chat|terminal)`, `floating/files`)).toBeUndefined();
    });

    it(`reads a stray % as the text it says`, () => {
        expect(matchPattern(`agents/:id`, `agents/100%`)).toEqual({ id: `100%` });
    });
});

describe(`a link's address`, () => {
    it(`carries its query and hash, a key with no value left out`, () => {
        expect(insidePath(SB, page.sandboxSettings(`agent`, { query: { section: `tools`, mine: ``, focus: undefined }, hash: `#voice` }))).toBe(
            `/s/${SB}/settings/agent?section=tools#voice`,
        );
        expect(homePath(SB, page.agents({ query: { focus: `a`, view: `x` }, hash: `top` }))).toBe(`/home/${SB}/agents?focus=a&view=x#top`);
    });

    it(`draws the account's pages in either frame, and no sandbox's page in Home's without its sandbox`, () => {
        expect(homePath(SB, page.account(`appearance`))).toBe(`/home/account/appearance`);
        expect(insidePath(SB, page.account(`appearance`))).toBe(`/s/${SB}/account/appearance`);
        expect(() => homePath(undefined, page.agents())).toThrow(/sandbox/);
    });

    it(`writes a sandbox's home conversation as Home's own page there, and beside its rail as a page of its own`, () => {
        expect(homePath(SB, page.assistant({ query: { talk: `a1` } }))).toBe(`/home/${SB}?talk=a1`);
        expect(insidePath(SB, page.assistant())).toBe(`/s/${SB}/assistant`);
    });

    it(`names the pages that are no sandbox's, and a desktop window's own`, () => {
        expect(topPath(`login`, {}, { returnTo: `/s/${SB}/agents` })).toBe(`/login?returnTo=%2Fs%2F${SB}%2Fagents`);
        expect(topPath(`root`)).toBe(`/`);
        expect(localPath(`account`, { tab: `data` })).toBe(`/account/data`);
    });
});

describe(`reading an address back`, () => {
    it.each(LINKS)(`reads %s back from both frames`, (_name, link) => {
        const params = Object.fromEntries(Object.entries(link.params).filter(([, value]) => value !== undefined));
        const read = { name: link.page, params };
        expect(parseAppPath(insidePath(SB, link))).toEqual<unknown>({ frame: { kind: `inside`, sandbox: SB }, page: read });
        const accounts = link.page === `account` || link.page === `deletedSandboxes`;
        const frame = accounts ? { kind: `home` } : { kind: `home`, sandbox: SB };
        // The home conversation is Home's own page, no page of the sandbox's.
        expect(parseAppPath(homePath(SB, link))).toEqual<unknown>(link.page === `assistant` ? { frame } : { frame, page: read });
    });

    it(`reads the frames with no page, and nothing of an address that is no shell page's`, () => {
        expect(parseAppPath(insidePath(SB))).toEqual({ frame: { kind: `inside`, sandbox: SB } });
        expect(parseAppPath(`${homePath(SB)}?x=1`)).toEqual({ frame: { kind: `home`, sandbox: SB } });
        expect(parseAppPath(homePath())).toEqual({ frame: { kind: `home` } });
        expect([`/login`, `/agents`, `/s/${SB}/nowhere`, floatingPath(SB, `chat`)].map(parseAppPath)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
    });

    it(`reads a floating window's panel, and no panel it does not have`, () => {
        expect(parseFloatingPath(floatingPath(SB, `chat`))).toEqual({ sandbox: SB, panel: `chat` });
        expect(parseFloatingPath(`/s/${SB}/floating/files`)).toBeUndefined();
    });
});

// Bookmarks, e-mails and installed apps still hold these.
describe(`the addresses from before frames`, () => {
    it.each([
        // Every page that moved, and one that only gained its frame.
        [`/agents/c1?view=changes`, `inside`, `/s/${SB}/agents/c1?view=changes`],
        [`/needs?focus=c1`, `inside`, `/s/${SB}/agents?focus=c1`],
        [`/desktop`, `inside`, `/s/${SB}/browsers/desktop`],
        [`/preview?target=shop`, `inside`, `/s/${SB}/browsers/preview:shop`],
        [`/sandbox/devices?machine=m1`, `inside`, `/s/${SB}/devices?machine=m1`],
        [`/capabilities/github?edit=i1`, `inside`, `/s/${SB}/connections/github?edit=i1`],
        [`/connections/github?edit=i1`, `inside`, `/s/${SB}/connections/github?edit=i1`],
        [`/messages/sam?call=c1`, `inside`, `/s/${SB}/contacts/sam?call=c1`],
        [`/contacts/sam`, `inside`, `/s/${SB}/contacts/sam`],
        [`/connect?provider=claude#x`, `inside`, `/s/${SB}/settings/models?provider=claude#x`],
        [`/sandbox/audit`, `inside`, `/s/${SB}/settings/audit`],
        [`/sandbox/audit?section=keeping`, `inside`, `/s/${SB}/settings/retention`],
        [`/sandbox/areas`, `inside`, `/s/${SB}/settings/access?section=shared`],
        [`/settings/appearance`, `home`, `/home/account/appearance`],
        [`/sandbox/deleted`, `home`, `/home/deleted-sandboxes`],
    ] as const)(`%s means its page, %s`, (old, frame, now) => {
        const target = legacyTarget(old)!;
        expect(target.frame).toBe(frame);
        expect(frame === `inside` ? insidePath(SB, target.link) : homePath(SB, target.link)).toBe(now);
    });

    it(`takes the sandbox an old link named out of the page's query, for the reader to read`, () => {
        expect(legacySandbox(`/agents/c1?sandbox=${SB}&view=changes`)).toBe(SB);
        expect(legacyTarget(`/agents/c1?sandbox=${SB}&view=changes`)?.link.query).toEqual({ view: `changes` });
        expect(legacySandbox(`/agents`)).toBeUndefined();
    });

    it(`is no address of today's scheme or a top page`, () => {
        expect([`/s/${SB}/agents`, `/home`, `/login`].map(legacyTarget)).toEqual([undefined, undefined, undefined]);
    });

    // A push names its page in this form, and one that did not read back opened Home (a phone's requests, 2026-12-22).
    it.each(LINKS)(`writes %s in the old form an installed app reads, and reads it back`, (_name, link) => {
        const old = legacyPathOf({ ...link, query: { view: `changes` } }, SB);
        expect(old).toEndWith(`?view=changes&sandbox=${SB}`);
        expect(insidePath(SB, legacyTarget(old)!.link)).toBe(insidePath(SB, { ...link, query: { view: `changes` } }));
    });
});
