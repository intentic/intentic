import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { PLATFORM_SITE_ORIGIN } from "@intentic/constants";
import { fillScript, inPage, selectScript, textWaitScript } from "@intentic/browser/actions";
import { clickRef, collectPage, describeRef, pressKeyOnPage, readPageText, scrollPage } from "@intentic/browser/in-page";
import { type PageElement, renderPage, toPageState } from "@intentic/browser/page";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { about } from "./activity.js";
import type { AppBrowser, Look, Tab } from "./app.js";
import { type Deed, type Leave, NOT_A_PAGE, PAUSED, quoted, Refused } from "./consent.js";

// WHAT AN AGENT CAN DO IN INTENTIC BROWSER, in the words and the shapes the extension's tools have for a Chrome or an Edge
// (`_devices/webext`, background/mcp.ts), so an agent that knows one knows the other. Every action answers with the page
// as it stands afterwards. The page side of each is @intentic/browser's.

// What one call works with: the conversation's own, or a sandbox's.
export interface Desk {
    readonly browser: AppBrowser;
    readonly consent: Leave;
    // The folder the conversation works in, whose window its tabs open in; nothing for a sandbox's agent, whose tabs open
    // where the person browses.
    readonly folder: string | undefined;
    // The origins of the sandboxes this browser is paired with, whose own app is never a page to work on.
    readonly sandboxes: () => readonly string[];
    // The tabs it opened, and those its pages opened: the ones it may leave a page on or close.
    readonly mine: Set<number>;
    // The tab it opened last: where a call that names none works.
    tab: number | undefined;
}

type Answer = Record<string, unknown>;

// What the page's scripts answer, read for what is used of them.
const ElementSchema: z.ZodType<PageElement> = z.object({
    ref: z.string(),
    role: z.string(),
    name: z.string(),
    value: z.string().optional(),
    size: z.string().optional(),
});
const SnapshotSchema = z.object({
    url: z.string(),
    title: z.string(),
    truncated: z.boolean(),
    loading: z.boolean(),
    elements: z.array(ElementSchema),
});
const TextSchema = z.object({ url: z.string(), title: z.string(), text: z.string(), truncated: z.boolean() });
const DescribedSchema = z.object({ ok: z.boolean(), role: z.string(), name: z.string(), sensitive: z.boolean() });
const DoneSchema = z.object({ ok: z.boolean(), message: z.string() });
const PickedSchema = z.object({ picked: z.array(z.string()) });
const WaitedSchema = z.object({ met: z.boolean() });
const NoteSchema = z.string().nullish();

const PLATFORM_HOST = new URL(PLATFORM_SITE_ORIGIN).hostname;
const PLATFORM_HOST_SUFFIX = `.${PLATFORM_HOST}`;

export const looking = async (desk: Desk): Promise<Look> => {
    const look = await desk.browser.look();
    if (look.paused) {
        throw new Refused(PAUSED);
    }
    return look;
};

export const tabNamed = (desk: Desk, look: Look, id: number | undefined): Tab => {
    const wanted = id ?? desk.tab;
    const found = look.tabs.find((tab) => tab.id === wanted);
    if (found === undefined) {
        throw new Refused(
            wanted === undefined ? `You have no tab yet: open a page, or name a tab from \`tabs\`.` : `Tab ${wanted} is closed. List the tabs again.`,
        );
    }
    if (found.site !== null) {
        about({ site: found.site });
    }
    return found;
};

/** The tab with the site its page is on; refused where it holds no page. */
export const addressed = (tab: Tab): { readonly tab: Tab; readonly site: string } => {
    if (tab.site === null) {
        throw new Refused(NOT_A_PAGE);
    }
    return { tab, site: tab.site };
};

const pageOf = async (desk: Desk, tab: Tab, site: string): Promise<string> => {
    const raw = SnapshotSchema.parse(await desk.browser.run(tab.id, site, inPage(collectPage)));
    const page = renderPage(toPageState(raw), raw.truncated);
    return raw.loading ? `${page}\n(still loading: take another snapshot if what you need is missing)` : page;
};

// The page a tab came to, where it may be read; where it may not, only that it went elsewhere.
const pageAt = async (desk: Desk, look: Look, tab: Tab): Promise<string> =>
    tab.site !== null && desk.consent.readable(look, tab)
        ? pageOf(desk, tab, tab.site)
        : `The page is now on another site, which you have not been let read. Take a snapshot to ask for it.`;

// The element a ref names on a page that may be acted on, held in the page under a pin for the action itself: a snapshot
// taken while the person decides renumbers every ref, and their yes is for this one.
interface Aimed {
    readonly tab: Tab;
    readonly site: string;
    readonly pin: string;
    readonly name: string;
    // Every tab open before the action, to tell the ones it opens.
    readonly open: ReadonlySet<number>;
}

export const idsIn = (look: Look): ReadonlySet<number> => new Set(look.tabs.map((held) => held.id));

/** The page after something was done on it, saying where it went if it went anywhere. The yes to the action covers seeing
 * what it did, on the same site. */
export const afterwards = async (desk: Desk, { tab: before, site, open }: Pick<Aimed, `tab` | `site` | `open`>, did: string): Promise<Answer> => {
    let now: Tab;
    try {
        now = await desk.browser.settle(before.id);
    } catch {
        // the one way a tab stops answering for itself is that it closed
        return textResult(`${did}. The tab then closed.`);
    }
    if (now.site === site) {
        desk.consent.showed(now);
    }
    const look = await looking(desk);
    const opened = look.tabs.filter((tab) => tab.agent && !open.has(tab.id));
    for (const { id } of opened) {
        desk.mine.add(id);
    }
    const moved = now.url === before.url || now.site !== site ? `` : ` The page went to ${now.url}.`;
    const beside = opened.length === 0 ? `` : ` Also open: ${opened.map(({ id }) => `[${id}]`).join(`, `)}.`;
    return textResult(`${did}.${moved}${beside}\n\n${await pageAt(desk, look, now)}`);
};

const aim = async (desk: Desk, id: number | undefined, ref: string, wants: (name: string) => Deed, judged: boolean): Promise<Aimed> => {
    const look = await looking(desk);
    const { tab, site } = addressed(tabNamed(desk, look, id));
    const pin = randomUUID();
    const described = DescribedSchema.parse(await desk.browser.run(tab.id, site, inPage(describeRef, ref, pin)));
    if (!described.ok) {
        throw new Refused(`No element ${ref} on this page: take a new snapshot, the page has changed.`);
    }
    const name = described.name === `` ? ref : described.name;
    about({ what: name });
    const deed = wants(name);
    if (judged && described.sensitive) {
        await desk.consent.ask(look, { site, need: `act`, deed, about: tab.url, everyTime: true });
    } else if (!desk.consent.covers(look, site, `act`)) {
        await desk.consent.ask(look, { site, need: `act`, deed, about: tab.url });
    }
    return { tab, site, pin, name, open: idsIn(look) };
};

const done = (answer: unknown): void => {
    const { ok, message } = DoneSchema.parse(answer);
    if (!ok) {
        throw new Refused(message);
    }
};

/** The page an agent named, where it is one an agent may be on at all. */
export const addressOf = (desk: Pick<Desk, `sandboxes`>, said: string): URL => {
    const text = /^[a-z][a-z\d+.-]*:\/\//i.test(said) ? said : `https://${said}`;
    const url = URL.parse(text);
    if (url === null || (url.protocol !== `http:` && url.protocol !== `https:`)) {
        throw new Refused(`"${said}" is not the address of a web page.`);
    }
    // The app refuses these too (agent_access.rs `own`): said here before the person is asked about one.
    if (url.hostname === PLATFORM_HOST || url.hostname.endsWith(PLATFORM_HOST_SUFFIX)) {
        throw new Refused(`Intentic's own pages are never a page to work on in the browser.`);
    }
    if (desk.sandboxes().includes(url.origin)) {
        throw new Refused(`That is a sandbox's own app, which is never a page to work on in the browser.`);
    }
    return url;
};

const listed = (desk: Desk, look: Look): string => {
    const rows = look.tabs.map((tab) => {
        const shown = desk.consent.readable(look, tab) ? `${quoted(tab.title ?? ``)} ${tab.url}` : `(a page you have not been let read)`;
        const marks = [
            desk.mine.has(tab.id) ? `yours` : tab.agent ? `another agent's` : `the person's`,
            ...(tab.account == null ? [] : [`signed in as their account ${quoted(tab.account)}`]),
            ...(tab.front === true ? [`in front`] : []),
            ...(tab.id === desk.tab ? [`where you work now`] : []),
        ];
        return `[${tab.id}] ${shown} (${marks.join(`, `)})`;
    });
    return rows.length === 0 ? `No tabs are open.` : rows.join(`\n`);
};

const required = z.string().min(1);
const tab = z.number().int().optional().describe("Which tab, from `tabs`. Omit for the one you opened last.");
const ref = required.describe("An element's [e…] reference from the last snapshot.");

/** The longest one wait_for waits, which the app's own limit on a script (agent_access.rs RUNS) stands above. */
const MAX_WAIT_SECONDS = 30;

export const BROWSER_TOOLS: readonly McpTool<Desk>[] = [
    tool({
        name: "tabs",
        description:
            "The tabs open in the Intentic app's browser, the person's own signed-in one on this computer: yours, and theirs. A page on a site you have not been let read is listed without its address. One signed in with another account of theirs says so, and is asked about by itself.",
        effect: "read",
        input: z.object({}),
        run: async (_, desk: Desk) => textResult(listed(desk, await looking(desk))),
    }),
    tool({
        name: "open",
        description:
            "Open a page in the Intentic app's browser and answer with it once it has loaded. It opens in a tab of yours, behind whatever the person has in front, with their own sign-ins. The person is asked first, on a card in this conversation, unless they already allowed the site.",
        effect: "write",
        input: z.object({
            url: required.describe("The page to open. A bare host like example.com is fine."),
            tab: z.enum(["current", "new"]).default("current").describe("Reuse the tab you opened last, or open another."),
        }),
        run: async ({ url, tab: where }, desk: Desk) => {
            const target = addressOf(desk, url);
            about({ site: target.origin });
            const look = await looking(desk);
            if (!desk.consent.covers(look, target.origin, `read`)) {
                await desk.consent.ask(look, { site: target.origin, need: `read`, deed: { kind: `open` }, about: target.href });
            }
            // One its page opened with another account of the person's stays that account's: this is a page as they usually have it.
            const mine =
                where === "current" ? look.tabs.find((held) => held.id === desk.tab && desk.mine.has(held.id) && held.account == null) : undefined;
            const opened = mine === undefined ? await desk.browser.open(desk.folder, target.href) : await desk.browser.go(mine.id, target.href);
            desk.tab = opened.id;
            desk.mine.add(opened.id);
            if (opened.site === target.origin) {
                desk.consent.showed(opened);
            }
            return textResult(await pageAt(desk, look, opened));
        },
    }),
    tool({
        name: "snapshot",
        description:
            "What the page shows right now: every element you can click or type into, each with a reference like [e12]. References die with the page.",
        effect: "read",
        input: z.object({ tab }),
        run: async ({ tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, id);
            return textResult(await pageOf(desk, found, await desk.consent.read(look, found)));
        },
    }),
    tool({
        name: "read",
        description: "The page as readable text, for answering questions about it; `snapshot` is for acting on it.",
        effect: "read",
        input: z.object({ tab }),
        run: async ({ tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, id);
            const site = await desk.consent.read(look, found);
            const page = TextSchema.parse(await desk.browser.run(found.id, site, inPage(readPageText)));
            const text = page.text === `` ? `(no readable text on this page: try a snapshot)` : page.text;
            return textResult(`Page: ${page.title}\n${page.url}\n\n${text}${page.truncated ? `\n…(cut here)` : ``}`);
        },
    }),
    tool({
        name: "click",
        description:
            "Click an element by its [e…] reference, and answer with the page afterwards. Where passwords, money or deletion are concerned the person is asked every time.",
        effect: "destructive",
        input: z.object({ ref, tab }),
        run: async ({ ref: at, tab: id }, desk: Desk) => {
            const aimed = await aim(desk, id, at, (what) => ({ kind: `click`, what }), true);
            done(await desk.browser.run(aimed.tab.id, aimed.site, inPage(clickRef, at, aimed.pin)));
            return afterwards(desk, aimed, `Clicked ${quoted(aimed.name)}`);
        },
    }),
    tool({
        name: "fill",
        description:
            "Type into a field by its [e…] reference, replacing what is there, and answer with the page afterwards. `submit` presses Enter after it.",
        effect: "destructive",
        input: z.object({ ref, text: z.string(), submit: z.boolean().default(false), tab }),
        run: async ({ ref: at, text, submit, tab: id }, desk: Desk) => {
            const aimed = await aim(desk, id, at, (what) => ({ kind: `type`, what, text, ...(submit ? { submit } : {}) }), submit);
            const note = NoteSchema.parse(await desk.browser.run(aimed.tab.id, aimed.site, fillScript(at, text, submit, aimed.pin)));
            return afterwards(desk, aimed, `Typed into ${quoted(aimed.name)}${note == null ? `` : ` (${note})`}`);
        },
    }),
    tool({
        name: "select_option",
        description: "Choose in a dropdown by its [e…] reference, by an option's value or the label a snapshot shows.",
        effect: "write",
        input: z.object({ ref, values: z.array(required).min(1), tab }),
        run: async ({ ref: at, values, tab: id }, desk: Desk) => {
            const aimed = await aim(desk, id, at, () => ({ kind: `choose`, what: values.join(`, `) }), false);
            const { picked } = PickedSchema.parse(await desk.browser.run(aimed.tab.id, aimed.site, selectScript(at, values)));
            return afterwards(desk, aimed, `Chose ${quoted(picked.join(`, `))}`);
        },
    }),
    tool({
        name: "key",
        description: 'Press a key for the page as a whole, wherever its focus is: "Enter", "Escape", "ArrowDown". `fill` types into a field.',
        effect: "destructive",
        input: z.object({ key: required, tab }),
        run: async ({ key, tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const { tab: found, site } = addressed(tabNamed(desk, look, id));
            if (!desk.consent.covers(look, site, `act`)) {
                await desk.consent.ask(look, { site, need: `act`, deed: { kind: `press`, what: key }, about: found.url });
            }
            done(await desk.browser.run(found.id, site, inPage(pressKeyOnPage, key)));
            return afterwards(desk, { tab: found, site, open: idsIn(look) }, `Pressed ${key}`);
        },
    }),
    tool({
        name: "scroll",
        description: "Scroll the page by about that many screens, when what you need is not in the snapshot yet.",
        effect: "write",
        input: z.object({
            direction: z.enum(["up", "down", "left", "right"]).default("down"),
            amount: z.number().int().min(1).max(10).default(1),
            tab,
        }),
        run: async ({ direction, amount, tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, id);
            const site = await desk.consent.read(look, found);
            done(await desk.browser.run(found.id, site, inPage(scrollPage, direction, amount)));
            return textResult(await pageOf(desk, found, site));
        },
    }),
    tool({
        name: "wait_for",
        description: `Wait until \`text\` is on the page, \`textGone\` is off it, or both, and answer with the page. Waits ${MAX_WAIT_SECONDS} seconds at most; call again to go on.`,
        effect: "read",
        input: z
            .object({
                text: required.optional(),
                textGone: required.optional(),
                seconds: z.number().min(1).max(MAX_WAIT_SECONDS).default(10),
                tab,
            })
            .refine(({ text, textGone }) => text !== undefined || textGone !== undefined, `say what to wait for: \`text\`, \`textGone\` or both`),
        run: async ({ text, textGone, seconds, tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, id);
            const site = await desk.consent.read(look, found);
            const { met } = WaitedSchema.parse(await desk.browser.run(found.id, site, textWaitScript(text, textGone, seconds * 1000)));
            return textResult(`${met ? `It is there.` : `Not yet, after ${seconds} seconds.`}\n\n${await pageOf(desk, found, site)}`);
        },
    }),
    tool({
        name: "screenshot",
        description: "A picture of the page, for a tab in front on the person's screen.",
        effect: "read",
        input: z.object({ tab }),
        run: async ({ tab: id }, desk: Desk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, id);
            const site = await desk.consent.read(look, found);
            return { content: [{ type: "image", data: await desk.browser.picture(found.id, site), mimeType: "image/jpeg" }] };
        },
    }),
    tool({
        name: "close",
        description: "Close a tab you opened.",
        effect: "write",
        input: z.object({ tab }),
        run: async ({ tab: id }, desk: Desk) => {
            const found = tabNamed(desk, await looking(desk), id);
            if (!desk.mine.has(found.id)) {
                throw new Refused(`That tab is not yours: leave it open.`);
            }
            await desk.browser.close(found.id);
            desk.mine.delete(found.id);
            if (desk.tab === found.id) {
                desk.tab = undefined;
            }
            return textResult(`Closed.`);
        },
    }),
];

/** What a tool that failed says: the reason in words, whichever side gave it. */
export const failureWords = (error: unknown): string =>
    error instanceof z.ZodError ? `The page gave no answer that could be read. Try again.` : errorMessage(error);

/** The server's name, which harnesses put before its tools' names. */
export const BROWSER_SERVER = `intentic-browser`;

const NAMES: ReadonlySet<string> = new Set(BROWSER_TOOLS.map((entry) => `mcp__${BROWSER_SERVER}__${entry.name}`));

/** Whether a harness's own question about a call is about one of these tools, which ask the person themselves. */
export const asksItself = (title: string | null | undefined): boolean => title != null && NAMES.has(title);
