import "@intentic/testing/dom";
import { insidePath, type LinkQuery, page, type PageLink } from "@intentic/sandbox-contract/app-routes";
import { computed, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { readRoutesOf } from "../../lib/routes/links";
import { receiveDesktopShown } from "../window/onScreen";
import { areasFrom, doorTo, installDoors } from "./doors";

/* Where a section's door leads: back to what was last open in it, from anywhere else; to its front page, from itself. A real
   router with one record standing for every page, since the doors read addresses and nothing else. */

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;
// The clock alone: the router's own promises run on real time.
let clock = jest.spyOn(Date, `now`);
const setClock = (at: number): void => {
    clock.mockRestore();
    clock = jest.spyOn(Date, `now`).mockReturnValue(at);
};
const view = { render: () => null };

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: `/`, component: view },
        { path: `/s/:sandbox/:rest(.*)*`, meta: { frame: `inside` }, component: view },
    ],
});
readRoutesOf(router);
installDoors(router);
// As the shell hands it in: a forge's board stands under the Inbox's tile.
areasFrom((name) => (name === `forge-inbox` || name === `pipelines` ? `inbox` : undefined));

const at = (link: PageLink, sandbox = `one`): string => insidePath(sandbox, link);
// One address whatever order its query is written in.
const read = (address: string): { path: string | undefined; query: Record<string, string> } => {
    const [path, query] = address.split(`?`);
    return { path, query: Object.fromEntries(new URLSearchParams(query)) };
};
const go = async (link: PageLink, sandbox = `one`): Promise<void> => {
    activeSandboxId.value = sandbox;
    await router.push(at(link, sandbox));
};
const elsewhere = async (): Promise<void> => go(page.browsers());

beforeEach(async () => {
    setClock(NOW);
    activeSandboxId.value = `one`;
    await router.push(`/`);
    localStorage.clear();
});
afterEach(() => clock.mockRestore());

describe(`a door from another section`, () => {
    it(`leads to the section's front page when nothing was open in it`, async () => {
        await elsewhere();

        expect(doorTo(at(page.agents()))).toBe(at(page.agents()));
    });

    it.each<[string, PageLink, PageLink]>([
        [`the agent under review`, page.agents(), page.agent(`fix-login`)],
        [`the conversation with a contact`, page.messages(), page.messages(`ana`)],
        [`the connection being edited, in its category`, page.capabilities(), page.capabilities(`github`, { query: { category: `code`, edit: `gh-1` } })],
        [`the computer open on Devices, which the Connections door holds`, page.capabilities(), page.devices({ query: { device: `rog`, part: `disk` } })],
        [`the part of a settings section`, page.sandboxSettings(), page.sandboxSettings(`agent`, { query: { section: `tools` } })],
        [`the account's section`, page.account(), page.account(`keybindings`)],
        [`whatever an extension's address says`, page.extension(`deployments`), page.extension(`deployments`, undefined, { query: { open: `api`, tab: `logs` } })],
        [`the Inbox's board and the finding open on it`, page.extension(`inbox`), page.extension(`forge-inbox`, undefined, { query: { repo: `web`, item: `42` } })],
    ])(`goes back to %s`, async (_what, door, left) => {
        await go(left);
        await elsewhere();

        expect(read(doorTo(at(door)))).toEqual(read(at(left)));
    });

    // Each of these runs something: a dialog, a sign-in, a computer's live screen or camera. A press that asked for a place
    // must not run it again.
    it.each<[string, PageLink, LinkQuery]>([
        [`an add dialog`, page.messages(), { add: `1` }],
        [`a provider's sign-in`, page.sandboxSettings(`models`), { provider: `openai` }],
        [`a setup walk`, page.capabilities(`github`), { setup: `1`, new: `1` }],
        [`a computer's screen, camera and microphone`, page.devices(), { device: `rog`, screen: `1`, watching: `s1`, transcript: `s2` }],
    ])(`never brings back %s`, async (_what, where, query) => {
        await go({ ...where, query });
        await elsewhere();
        const { device } = query;

        expect(doorTo(at({ ...where, params: where.page === `sandboxSettings` ? where.params : {} }))).toBe(
            at({ ...where, query: device === undefined ? {} : { device } }),
        );
    });

    it(`forgets a search overnight, and what was open after a weekend`, async () => {
        const left = page.capabilities(`github`, { query: { category: `code`, q: `git` } });
        await go(left);
        await elsewhere();
        const door = at(page.capabilities());

        expect(doorTo(door)).toBe(at(left));
        setClock(NOW + 15 * HOUR);
        expect(doorTo(door)).toBe(at(page.capabilities(`github`, { query: { category: `code` } })));
        setClock(NOW + 80 * HOUR);
        expect(doorTo(door)).toBe(door);
    });

    it(`is judged again when the window comes back from the tray, so a door drawn last week is not still last week's`, async () => {
        await go(page.messages(`ana`));
        await elsewhere();
        const drawn = computed(() => doorTo(at(page.messages())));
        expect(drawn.value).toBe(at(page.messages(`ana`)));

        receiveDesktopShown(false);
        await nextTick();
        setClock(NOW + 80 * HOUR);
        receiveDesktopShown(true);
        await nextTick();

        expect(drawn.value).toBe(at(page.messages()));
    });

    it(`counts from when the reader left, however long they stayed`, async () => {
        await go(page.capabilities(undefined, { query: { q: `git` } }));
        setClock(NOW + 11 * HOUR);
        await elsewhere();
        setClock(NOW + 20 * HOUR);

        expect(doorTo(at(page.capabilities()))).toBe(at(page.capabilities(undefined, { query: { q: `git` } })));
    });

    it(`keeps one sandbox's places out of another's, and the account's in both`, async () => {
        await go(page.agent(`fix-login`));
        await go(page.account(`keybindings`));
        await go(page.browsers(), `two`);

        expect(doorTo(at(page.agents(), `two`))).toBe(at(page.agents(), `two`));
        expect(doorTo(at(page.account(), `two`))).toBe(at(page.account(`keybindings`), `two`));
    });

    // A desktop's Workspace holds its own tabs, which know a closed one from an open one.
    it(`leaves a desktop's Workspace to its own tabs`, async () => {
        await go(page.workspace(`src/main.ts`));
        await elsewhere();

        expect(doorTo(at(page.workspace()))).toBe(at(page.workspace()));
    });
});

describe(`the door of the section on screen`, () => {
    it.each<[string, PageLink, PageLink, PageLink]>([
        [`closes the agent open over the board`, page.agents(), page.agent(`fix-login`), page.agents()],
        [
            `closes what is open and keeps what the list is narrowed to`,
            page.capabilities(),
            page.capabilities(`github`, { query: { category: `code`, q: `git`, edit: `gh-1` } }),
            page.capabilities(undefined, { query: { category: `code`, q: `git` } }),
        ],
        [
            `does the same for a view an extension draws`,
            page.extension(`forge-inbox`),
            page.extension(`forge-inbox`, undefined, { query: { repo: `web`, item: `42` } }),
            page.extension(`forge-inbox`, undefined, { query: { repo: `web` } }),
        ],
        [`leads from a source's board to the Inbox's own page`, page.extension(`inbox`), page.extension(`forge-inbox`, undefined, { query: { repo: `web` } }), page.extension(`inbox`)],
        [`leads from a settings section to the hub's first`, page.sandboxSettings(), page.sandboxSettings(`agent`, { query: { section: `tools` } }), page.sandboxSettings()],
    ])(`%s`, async (_what, door, shown, front) => {
        await go(shown);

        expect(doorTo(at(door))).toBe(at(front));
    });
});

it(`never changes a link that names a thing no door opens`, async () => {
    await go(page.agent(`fix-login`));
    await elsewhere();

    expect(doorTo(`/login`)).toBe(`/login`);
    expect(doorTo(at(page.browsers(`desktop`)))).toBe(at(page.browsers(`desktop`)));
});
