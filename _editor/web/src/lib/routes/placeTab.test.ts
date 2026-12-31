import { createMemoryHistory, createRouter } from "vue-router";
import { ASSISTANT_TAB, CONTACTS_TAB, FILES_TAB, isAssistantAlone, isFilesTab, isPlaceTab, keepsPlaceTab } from "./placeTab";
import { assistantTabPath, contactsTabPath, filesTabPath } from "./windowPaths";

// The tab Intentic Browser has for a sandbox's files stays on files, and the one for its contacts on them, whatever is pressed
// in it.

const SHOP = `s/:sandbox`;
const page = (name: `workspace` | `contacts` | `chat` | `assistant`) => ({ frame: `inside`, page: name }) as const;
const routerAt = async (path: string) => {
    const component = { render: () => null };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/${SHOP}/workspace/:path(.*)*`, component, meta: page(`workspace`) },
            { path: `/${SHOP}/chat`, component, meta: page(`chat`) },
            { path: `/${SHOP}/contacts/:contact?`, component, meta: page(`contacts`) },
            { path: `/${SHOP}/floating/files/:path(.*)*`, name: FILES_TAB, component, meta: page(`workspace`) },
            { path: `/${SHOP}/floating/contacts/:contact?`, name: CONTACTS_TAB, component, meta: page(`contacts`) },
            { path: `/${SHOP}/assistant`, component, meta: page(`assistant`) },
            { path: `/${SHOP}/floating/assistant`, name: ASSISTANT_TAB, component, meta: page(`assistant`) },
            { path: `/login`, component },
        ],
    });
    const elsewhere: string[] = [];
    router.beforeEach(keepsPlaceTab((asked) => void elsewhere.push(asked)));
    await router.push(path);
    const go = async (to: string): Promise<string> => {
        await router.push(to);
        return router.currentRoute.value.fullPath;
    };
    return { router, go, elsewhere };
};

it(`has an address for a sandbox's files and for each folder of them, spaces and all`, async () => {
    expect([filesTabPath(`shop`), filesTabPath(`shop`, `notes/2026 plans`)]).toEqual([
        `/s/shop/floating/files`,
        `/s/shop/floating/files/notes/2026%20plans`,
    ]);
    const { router } = await routerAt(filesTabPath(`shop`, `notes/2026 plans`));
    expect(isFilesTab(router.currentRoute.value)).toBe(true);
    expect(router.currentRoute.value.params[`path`]).toEqual([`notes`, `2026 plans`]);
});

it(`shows there what any link to a file or a folder leads to, its line and its place with it`, async () => {
    const { go, elsewhere } = await routerAt(`/s/shop/floating/files`);
    expect(await go(`/s/shop/workspace/src/app%20one.ts?line=4#top`)).toBe(`/s/shop/floating/files/src/app%20one.ts?line=4#top`);
    expect(await go(`/s/shop/workspace`)).toBe(`/s/shop/floating/files`);
    expect(elsewhere).toEqual([]);
});

it(`hands every other page of a sandbox on, another sandbox's files with them, and stays where it is`, async () => {
    const { go, elsewhere } = await routerAt(`/s/shop/floating/files/src`);
    expect([await go(`/s/shop/chat?id=1`), await go(`/s/docs/workspace/src`)]).toEqual([`/s/shop/floating/files/src`, `/s/shop/floating/files/src`]);
    expect(elsewhere).toEqual([`/s/shop/chat?id=1`, `/s/docs/workspace/src`]);
});

it(`keeps a sandbox's contacts in theirs, on whichever conversation is picked, and hands its files on`, async () => {
    expect([contactsTabPath(`shop`), contactsTabPath(`shop`, `c ada`)]).toEqual([`/s/shop/floating/contacts`, `/s/shop/floating/contacts/c%20ada`]);
    const { router, go, elsewhere } = await routerAt(contactsTabPath(`shop`));
    expect([isPlaceTab(router.currentRoute.value), isFilesTab(router.currentRoute.value)]).toEqual([true, false]);
    expect(await go(`/s/shop/contacts/c-ada?call=k1`)).toBe(`/s/shop/floating/contacts/c-ada?call=k1`);
    expect(await go(`/s/shop/contacts?add=1`)).toBe(`/s/shop/floating/contacts?add=1`);
    expect(await go(`/s/shop/contacts`)).toBe(`/s/shop/floating/contacts`);
    expect(elsewhere).toEqual([]);
    // Another place of it, by either of its addresses, and another sandbox's contacts.
    for (const path of [`/s/shop/workspace/src`, `/s/shop/floating/files`, `/s/docs/contacts`]) {
        expect(await go(path)).toBe(`/s/shop/floating/contacts`);
    }
    expect(elsewhere).toEqual([`/s/shop/workspace/src`, `/s/shop/floating/files`, `/s/docs/contacts`]);
});

it(`stands in the way of nothing else: signing in there, and a sandbox's own tab`, async () => {
    const { go } = await routerAt(`/s/shop/floating/files`);
    expect(await go(`/login`)).toBe(`/login`);
    const { go: inSandbox, elsewhere } = await routerAt(`/s/shop/chat`);
    expect(await inSandbox(`/s/shop/workspace/src`)).toBe(`/s/shop/workspace/src`);
    expect(elsewhere).toEqual([]);
});

it(`keeps the assistant on Intentic OS's desktop where it is, whatever is pressed in it`, async () => {
    const { router, go, elsewhere } = await routerAt(assistantTabPath(`shop`));
    expect([isAssistantAlone(router.currentRoute.value), isPlaceTab(router.currentRoute.value)]).toEqual([true, true]);
    expect(await go(`/s/shop/assistant`)).toBe(`/s/shop/floating/assistant`);
    expect(elsewhere).toEqual([]);
    expect(await go(`/s/shop/chat?id=1`)).toBe(`/s/shop/floating/assistant`);
    expect(elsewhere).toEqual([`/s/shop/chat?id=1`]);
    // Another of the person's is picked there, and it is that one's from then on.
    expect(await go(assistantTabPath(`docs`))).toBe(`/s/docs/floating/assistant`);
});
