import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { CALL, fakeHarness, said, watch, type Watched, world, type World } from "./world.js";

// An agent on this computer in the person's browser: a real harness process calling the tools over HTTP, the app played by
// the test, the person answering the cards through the chat's own procedures. What the page's scripts do in a page is
// @intentic/browser's to test; here the app answers for them by what each is for.

const SHOP = `https://shop.example`;
const tabAt = (url: string, extra: Record<string, unknown> = {}) => ({
    id: 4,
    url,
    site: new URL(url).origin,
    title: `A page`,
    loading: false,
    agent: true,
    ...extra,
});

const pageApp = () => {
    const asked: Record<string, unknown>[] = [];
    // What was open before: the person's own tab, and one an agent of another conversation left.
    const before = [tabAt(`https://mail.example/`, { id: 1, agent: false }), tabAt(`https://news.example/`, { id: 2 })];
    let tab: ReturnType<typeof tabAt> | undefined;
    // What a click does to the tab, and what the element clicked is.
    const page = { lands: undefined as string | undefined, element: { name: `Details`, sensitive: false }, paused: false, before: false };
    const run = (script: string): unknown => {
        if (script.includes(`sensitive`)) {
            return { ok: true, role: `button`, ...page.element };
        }
        if (script.includes(`pointerdown`)) {
            tab = tabAt(page.lands ?? tab?.url ?? ``);
            return { ok: true, message: `clicked` };
        }
        if (script.includes(`querySelector("main")`) || script.includes(`querySelector('main')`)) {
            return { url: tab?.url, title: `A page`, text: `The words of the page.`, truncated: false };
        }
        return {
            url: tab?.url,
            title: `A page`,
            truncated: false,
            loading: false,
            elements: [{ ref: `e0`, role: `button`, name: page.element.name }],
        };
    };
    const ask = async (body: Readonly<Record<string, unknown>>): Promise<unknown> => {
        asked.push({ ...body });
        switch (body[`do`]) {
            case `look`:
                return { paused: page.paused, sites: {}, tabs: [...(page.before ? before : []), ...(tab === undefined ? [] : [tab])] };
            case `open`:
                tab = tabAt(String(body[`url`]));
                return tab;
            case `settle`:
                return tab;
            case `close`:
                tab = undefined;
                return undefined;
            case `run`:
                return run(String(body[`script`]));
            default:
                return undefined;
        }
    };
    return { ask, asked, page, did: (what: string) => asked.filter((body) => body[`do`] === what) };
};

describe(`an agent on this computer in the person's browser`, () => {
    let at: World;
    let app: ReturnType<typeof pageApp>;
    let listening: ReturnType<typeof Bun.serve>;
    const started = async (...flags: string[]): Promise<void> => {
        app = pageApp();
        listening = Bun.serve({
            hostname: `127.0.0.1`,
            port: 0,
            fetch: (request) => at.agents.browser?.(request) ?? new Response(null, { status: 404 }),
        });
        at = await world(fakeHarness(...flags), true, { ask: app.ask, url: () => `http://127.0.0.1:${listening.port}/` });
    };
    afterEach(async () => {
        await listening.stop(true);
        await at.dispose();
    });

    const agent = () => at.agents.proceduresFor(at.folder).agent;
    const say = (prompt: string) => agent().run?.({ conversationId: `otter-k7mq`, prompt }, CALL);
    // The cards in a set of rows, as the chat draws them.
    const cardsIn = (watched: Watched) => watched.rows.flatMap((row) => (row.permission === undefined ? [] : [row.permission]));
    // Watches the turn to its end, answering each card as it comes.
    const answering = async (...answers: Omit<Extract<AgentReply, { kind: `permission` }>, `kind` | `requestId`>[]): Promise<Watched> => {
        const seen = new Set<string>();
        return watch(at.agents, at.folder, `otter-k7mq`, (watched) => {
            for (const card of cardsIn(watched)) {
                const answer = seen.has(card.requestId) ? undefined : answers[seen.size];
                seen.add(card.requestId);
                if (answer !== undefined) {
                    void agent().reply?.({ kind: `permission`, requestId: card.requestId, ...answer }, CALL);
                }
            }
            return false;
        });
    };
    const answersOf = (watched: Watched): string[] =>
        said(watched.rows)
            .split(`---`)
            .map((part) => part.trim())
            .filter((part) => part !== ``);

    it(`asks before it opens a page, reads it on that yes, and asks again before it clicks`, async () => {
        await started();
        await say([`browse open {"url":"shop.example/a"}`, `browse read`, `browse click {"ref":"e0"}`].join(`\n`));
        const watched = await answering({ decision: `once` }, { decision: `once` });
        expect(cardsIn(watched).map((card) => card.title)).toEqual([`Open shop.example in your browser`, `Click “Details” on shop.example`]);
        const [opened, read, clicked] = answersOf(watched);
        expect(opened).toContain(`[e0] button "Details"`);
        expect(read).toContain(`The words of the page.`);
        expect(clicked).toContain(`Clicked “Details”.`);
        // The tab opens in the window on the conversation's own folder, and every script names the site it was allowed on.
        expect(app.did(`open`)).toEqual([{ do: `open`, folder: at.folder.root, url: `${SHOP}/a` }]);
        expect(new Set(app.did(`run`).map((body) => body[`on`]))).toEqual(new Set([SHOP]));
    });

    it(`does nothing where the person said no, and the turn goes on`, async () => {
        await started();
        await say([`browse open {"url":"shop.example"}`, `browse tabs`].join(`\n`));
        const [opened, tabs] = answersOf(await answering({ decision: `deny`, feedback: `skip it` }));
        expect(opened).toContain(`refused: The person said no`);
        expect(tabs).toBe(`No tabs are open.`);
        expect(app.did(`open`)).toEqual([]);
    });

    it(`does not say where a page went when it left the site that was allowed`, async () => {
        await started();
        app.page.lands = `https://elsewhere.example/account?id=9`;
        await say([`browse open {"url":"shop.example"}`, `browse click {"ref":"e0"}`, `browse tabs`].join(`\n`));
        const [, clicked, tabs] = answersOf(await answering({ decision: `always` }, { decision: `always` }));
        expect(clicked).toContain(`on another site`);
        expect(`${clicked}${tabs}`).not.toContain(`elsewhere.example`);
    });

    it(`knows its own tabs from the person's and another agent's, and closes only its own`, async () => {
        await started();
        app.page.before = true;
        const lines = [
            `browse open {"url":"shop.example"}`,
            `browse tabs`,
            `browse close {"tab":1}`,
            `browse close {"tab":2}`,
            `browse close {}`,
            `browse tabs`,
        ];
        await say(lines.join(`\n`));
        const [, tabs, theirs, others, , left] = answersOf(await answering({ decision: `once` }));
        const kept = `[1] (a page you have not been let read) (the person's)\n[2] (a page you have not been let read) (another agent's)`;
        expect(tabs).toBe(`${kept}\n[4] “A page” ${SHOP}/ (yours, where you work now)`);
        expect([theirs, others]).toEqual([`refused: That tab is not yours: leave it open.`, `refused: That tab is not yours: leave it open.`]);
        expect(left).toBe(kept);
        expect(app.did(`close`)).toEqual([{ do: `close`, tab: 4 }]);
    });

    it(`asks about money every time, whatever was allowed before`, async () => {
        await started();
        app.page.element = { name: `Pay now`, sensitive: true };
        await say([`browse open {"url":"shop.example"}`, `browse click {"ref":"e0"}`, `browse click {"ref":"e0"}`].join(`\n`));
        const watched = await answering({ decision: `always` }, { decision: `once` }, { decision: `once` });
        expect(cardsIn(watched).map((card) => card.alwaysAsks)).toEqual([undefined, true, true]);
    });

    // A yes to everything answers the agent's own calls (asks.ts). A site, and a payment on one, waits for its own card.
    it(`asks about a site and about money in a conversation allowed everything, before it was and after`, async () => {
        await started();
        app.page.element = { name: `Pay now`, sensitive: true };
        const allowAll = () => at.agents.proceduresFor(at.folder).agents.autoApprove?.({ ids: [`otter-k7mq`], on: true }, CALL);
        await say([`browse open {"url":"shop.example"}`, `browse click {"ref":"e0"}`].join(`\n`));
        const allowed = new Set<string>();
        const opened: number[] = [];
        const watched = await watch(at.agents, at.folder, `otter-k7mq`, (seen) => {
            const card = cardsIn(seen).find((one) => one.status === `pending` && !allowed.has(one.requestId));
            if (card !== undefined) {
                allowed.add(card.requestId);
                void Promise.resolve(allowAll()).then(async () => {
                    // Still the reader's to answer: nothing moved on the yes to everything.
                    opened.push(app.did(`open`).length);
                    await agent().reply?.({ kind: `permission`, requestId: card.requestId, decision: `once` }, CALL);
                });
            }
            return false;
        });
        expect(cardsIn(watched).map((card) => [card.title, card.status])).toEqual([
            [`Open shop.example in your browser`, `allowed`],
            [`Click “Pay now” on shop.example`, `allowed`],
        ]);
        expect(opened).toEqual([0, 1]);
    });

    it(`does nothing at all while the person has agents paused`, async () => {
        await started();
        app.page.paused = true;
        await say(`browse open {"url":"shop.example"}`);
        const watched = await answering();
        expect(answersOf(watched)[0]).toContain(`paused agents`);
        expect(cardsIn(watched)).toEqual([]);
        // The app is asked how things stand and told of the refused call, for the person's list, and nothing else.
        expect(app.asked.map((body) => body[`do`])).toEqual([`look`, `did`]);
    });

    it(`never asks about Intentic's own pages, which no agent may work on`, async () => {
        await started();
        await say(`browse open {"url":"app.intentic.dev"}`);
        const watched = await answering();
        expect(answersOf(watched)[0]).toContain(`refused: Intentic's own pages`);
        expect(cardsIn(watched)).toEqual([]);
    });

    it(`tells a harness that takes no server over HTTP of none`, async () => {
        await started(`--no-servers`);
        await say(`browse tabs`);
        expect(answersOf(await answering())).toEqual([`no server`]);
    });

    it(`answers no page, and nobody without a bearer of its own`, async () => {
        await started();
        const url = `http://127.0.0.1:${listening.port}/`;
        const body = JSON.stringify({ jsonrpc: `2.0`, id: 1, method: `tools/list` });
        const status = async (headers: Record<string, string>): Promise<number> => (await fetch(url, { method: `POST`, headers, body })).status;
        expect(await status({})).toBe(401);
        expect(await status({ authorization: `Bearer guessed` })).toBe(401);
        expect(await status({ origin: `https://evil.example` })).toBe(403);
    });
});
