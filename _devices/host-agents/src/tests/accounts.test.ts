import { WebExtScopesSchema } from "@intentic/sandbox-contract/webext";
import type { Look, Tab } from "../browser/app.js";
import { Refused } from "../browser/consent.js";
import { sandboxLeave } from "../browser/sandbox-consent.js";
import { factsOf, type SandboxDesk, sandboxTools } from "../browser/sandbox-tools.js";
import { accountOf, originOf, shownSite } from "../browser/site.js";

// The person is signed in to one site twice. What an agent may do as one of the two it may not do as the other, and it is
// told which is which.

const GITHUB = `https://github.com`;
const AT_WORK = `${GITHUB} #3 Work`;
const tabOf = (id: number, site: string, extra: Partial<Tab> = {}): Tab => ({
    id,
    url: `${originOf(site)}/inbox`,
    site,
    title: `Inbox`,
    loading: false,
    agent: false,
    account: accountOf(site) ?? null,
    ...extra,
});

const desk = (sites: Look[`sites`], tabs: readonly Tab[]) => {
    const asked: Record<string, unknown>[] = [];
    const ran: string[] = [];
    const opened: string[] = [];
    const never = (): Promise<never> => Promise.reject(new Error(`not this test's`));
    const look = async (): Promise<Look> => ({ paused: false, sites, tabs: [...tabs] });
    const scopes = WebExtScopesSchema.parse({ read: `on`, act: `on`, scripts: `on`, confirm: `sensitive` });
    const mine = new Set(tabs.filter(({ agent }) => agent).map(({ id }) => id));
    // allow(type-assertion): what these tools ask of the app, and nothing it is not asked here
    const app = {
        askSite: async (ask: Record<string, unknown>) => {
            asked.push(ask);
            return `read`;
        },
        askDeed: never,
        tryScript: never,
    } as unknown as SandboxDesk[`app`];
    const made: SandboxDesk = {
        browser: {
            look,
            open: async (_folder, url) => {
                opened.push(url);
                return tabOf(9, new URL(url).origin, { agent: true });
            },
            go: never,
            run: async (_tab, site) => {
                ran.push(site);
                return { url: `${GITHUB}/inbox`, title: `Inbox`, text: `Three letters.`, truncated: false, loading: false, elements: [] };
            },
            settle: never,
            picture: never,
            close: never,
            allow: never,
            did: async () => undefined,
        },
        app,
        consent: sandboxLeave({ sandbox: `https://box.example`, app, scopes: () => scopes, mine }),
        folder: undefined,
        sandboxes: () => [],
        mine,
        tab: tabs.find(({ agent }) => agent)?.id,
        sandbox: `https://box.example`,
        token: `secret`,
        scopes: () => scopes,
        called: `Intentic app on Linux`,
        name: () => `Box`,
        tries: new Map(),
    };
    const does = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
        const tool = sandboxTools([], () => undefined).find((one) => one.name === name);
        try {
            return JSON.stringify(await tool?.call(args, made));
        } catch (error) {
            if (error instanceof Refused) {
                return `refused: ${error.message}`;
            }
            throw error;
        }
    };
    return { made, does, asked, ran, opened };
};

it.each([
    [GITHUB, GITHUB, undefined, `github.com`],
    [`http://localhost:5173`, `http://localhost:5173`, undefined, `http://localhost:5173`],
    [AT_WORK, GITHUB, `Work`, `github.com (Work)`],
    [`${GITHUB} #12 Mia #2 (old)`, GITHUB, `Mia #2 (old)`, `github.com (Mia #2 (old))`],
])(`takes %s apart, and says it as a person does`, (site, origin, account, shown) => {
    expect([originOf(site), accountOf(site), shownSite(site)]).toEqual([origin, account, shown]);
});

it(`reads a site only as the account a yes was given to`, async () => {
    const { does, ran } = desk({ [GITHUB]: `act` }, [tabOf(1, GITHUB), tabOf(2, AT_WORK)]);
    expect(await does(`read`, { tab: 1 })).toContain(`Three letters.`);
    const refused = await does(`read`, { tab: 2 });
    expect(refused).toContain(`ask_access with account "Work"`);
    expect(refused).not.toContain(`github`);
    expect(ran).toEqual([GITHUB]);
    // And the other way round.
    const other = desk({ [AT_WORK]: `read` }, [tabOf(1, GITHUB), tabOf(2, AT_WORK)]);
    expect(await other.does(`read`, { tab: 1 })).toContain(`refused`);
    expect(await other.does(`read`, { tab: 2 })).toContain(`Three letters.`);
    expect(other.ran).toEqual([AT_WORK]);
});

it(`says which account a tab is signed in with, on a page it may not read as well`, async () => {
    const { does } = desk({ [GITHUB]: `read` }, [tabOf(1, GITHUB), tabOf(2, AT_WORK)]);
    const listed = await does(`tabs`);
    expect(listed).toContain(`(the person's)`);
    expect(listed).toContain(`[2] (a page you have not been let read) (the person's, signed in as their account “Work”)`);
});

it(`asks about the account it names, and only where that one was not allowed`, async () => {
    const { does, asked } = desk({ [GITHUB]: `act` }, [tabOf(2, AT_WORK)]);
    expect(await does(`ask_access`, { origin: `github.com`, reason: `The invoices.` })).toContain(`already allowed on github.com.`);
    expect(await does(`ask_access`, { origin: `github.com`, reason: `The invoices.`, account: `Work` })).toContain(`reading github.com (Work)`);
    expect(asked).toEqual([{ sandbox: `https://box.example`, site: GITHUB, why: `The invoices.`, account: `Work` }]);
});

it(`opens a page as the person usually is, and never in a tab its own page opened as another`, async () => {
    const { does, opened } = desk({ [GITHUB]: `read`, [AT_WORK]: `read` }, [tabOf(4, AT_WORK, { agent: true })]);
    expect(await does(`open`, { url: `github.com/new` })).toContain(`Inbox`);
    expect(opened).toEqual([`${GITHUB}/new`]);
});

it(`tries no script as another account, and does not ask the person whether it may`, async () => {
    const { does } = desk({ [AT_WORK]: `act` }, [tabOf(4, AT_WORK, { agent: true })]);
    expect(await does(`script_try`, { source: `1` })).toContain(`no script runs`);
});

it(`tells the sandbox of the sites themselves alone, and the agent of all`, async () => {
    const { made, does } = desk({ [GITHUB]: `read`, [AT_WORK]: `act` }, []);
    expect((await factsOf(made)).grants).toEqual([{ origin: `${GITHUB}/*`, mode: `read` }]);
    const described = await does(`describe`);
    expect(described).toContain(`github.com: read only`);
    expect(described).toContain(`github.com (Work): read, click and type`);
});
