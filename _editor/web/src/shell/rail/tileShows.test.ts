import type { AskSource, InboxSource } from "@intentic/extension-api";
import { HOME_SEGMENT, homePath, insidePath, page, SANDBOX_PAGES, SANDBOX_SEGMENT } from "@intentic/sandbox-contract/app-routes";
import { createMemoryHistory, createRouter, type RouteRecordRaw } from "vue-router";
import { registerAskSource } from "../../features/asks/askSources";
import { inboxClaims, registerInboxSource } from "../../features/inbox/inboxSources";
import { readRoutesOf, routeName } from "../../lib/routes/links";
import { areaHomeOf, tileShows } from "./tileShows";

/* The rail's lit tile: its own page, and every page of the area it opens (a source's board is the Inbox's). A real router
   in the shell's shape, as links.test.ts builds one, so the area's address is made the way a template makes it. */

const view = { render: () => null };
const router = createRouter({
    history: createMemoryHistory(),
    routes: ([`extension`, `agents`] as const).flatMap((name): RouteRecordRaw[] => [
        { path: `/${SANDBOX_SEGMENT}/:sandbox/${SANDBOX_PAGES[name]}`, name: routeName(`inside`, name), meta: { frame: `inside`, page: name }, component: view },
        { path: `/${HOME_SEGMENT}/:sandbox/${SANDBOX_PAGES[name]}`, name: routeName(`home`, name), meta: { frame: `home`, page: name }, component: view },
    ]),
});

const BOX = `a1b2c3d4e5f6`;
const source: InboxSource = { view: `pipelines`, findings: () => [], open: () => undefined };

beforeAll(() => readRoutesOf(router));

it(`lights the Inbox's tile on a source's board, in either frame, and only while the source is the Inbox's`, async () => {
    const inbox = insidePath(BOX, page.extension(`inbox`));
    await router.push(insidePath(BOX, page.extension(`pipelines`)));
    expect(tileShows(router.currentRoute.value, inbox)).toBe(false);

    const handle = registerInboxSource(`pipelines`, source);
    try {
        expect(tileShows(router.currentRoute.value, inbox)).toBe(true);
        expect(tileShows(router.currentRoute.value, insidePath(BOX, page.extension(`pipelines`)))).toBe(true);
        expect(tileShows(router.currentRoute.value, insidePath(BOX, page.agents()))).toBe(false);

        await router.push(homePath(BOX, page.extension(`pipelines`, undefined, { query: { repo: `web` } })));
        expect(tileShows(router.currentRoute.value, inbox)).toBe(true);

        await router.push(insidePath(BOX, page.extension(`workflows`)));
        expect(tileShows(router.currentRoute.value, inbox)).toBe(false);
    } finally {
        handle.dispose();
    }
});

it(`files a source's board under the page that lists its source, and nothing else under any`, () => {
    expect(areaHomeOf(`pipelines`)).toBeUndefined();
    const inbox: InboxSource = { view: `pipelines`, findings: () => [], open: () => undefined };
    const asks: AskSource = { view: `approvals`, asks: () => [], open: () => undefined };
    const inboxHandle = registerInboxSource(`pipelines`, inbox);
    const asksHandle = registerAskSource(`approvals`, asks);
    try {
        expect(areaHomeOf(`pipelines`)).toBe(`inbox`);
        expect(areaHomeOf(`approvals`)).toBe(`asks`);
        expect(areaHomeOf(`inbox`)).toBeUndefined();
        expect(areaHomeOf(`asks`)).toBeUndefined();
        expect(areaHomeOf(`workflows`)).toBeUndefined();
    } finally {
        inboxHandle.dispose();
        asksHandle.dispose();
    }
});

it(`leaves a view its own tile when its source asks to keep it`, async () => {
    const handle = registerInboxSource(`deployments`, { ...source, view: `deployments`, ownTile: true });
    try {
        await router.push(insidePath(BOX, page.extension(`deployments`)));
        expect(areaHomeOf(`deployments`)).toBeUndefined();
        expect(inboxClaims(`deployments`, `deployments`)).toBe(false);
        expect(tileShows(router.currentRoute.value, insidePath(BOX, page.extension(`inbox`)))).toBe(false);
    } finally {
        handle.dispose();
    }
});
