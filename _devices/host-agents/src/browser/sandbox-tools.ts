import { randomUUID } from "node:crypto";
import { inPage } from "@intentic/browser/actions";
import { pinFocusedField, typeSecretInto } from "@intentic/browser/in-page";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import {
    WEBEXT_TICKET_TOOL,
    type WebExtFacts,
    type WebExtScopes,
    WebExtSecretAnswerSchema,
    webextSecretUrl,
    type WebExtSwitch,
} from "@intentic/sandbox-contract/webext";
import { z } from "zod";
import type { AppForSandboxes } from "./app.js";
import { PAUSED, Refused, shownSite } from "./consent.js";
import { switchedOn } from "./sandbox-consent.js";
import { addressOf, BROWSER_TOOLS, type Desk, looking, tabNamed } from "./tools.js";

// WHAT A SANDBOX'S AGENT CAN DO IN INTENTIC BROWSER: everything an agent of this computer can (tools.ts), under the switches
// on the sandbox's card, and what the extension's agents have beside it because their person is elsewhere: `describe` says
// which browser this is and what it may touch, and `ask_access` asks for a site.

// What one call from a sandbox works with. One desk per sandbox: its agents share the tabs they open, as they share the
// extension's window.
export interface SandboxDesk extends Desk {
    // The sandbox's own address, and the token this browser says itself by there.
    readonly sandbox: string;
    readonly token: string;
    readonly app: AppForSandboxes;
    readonly scopes: () => WebExtScopes;
    // `Intentic Browser 1.468 on Windows`.
    readonly called: string;
}

/** What this browser says of itself to a sandbox. */
export const factsOf = async (desk: SandboxDesk): Promise<WebExtFacts> => {
    const { paused, sites, tabs } = await desk.browser.look();
    return {
        browser: desk.called,
        tabs: tabs.length,
        grants: Object.entries(sites).map(([site, mode]) => ({ origin: `${site}/*`, mode })),
        paused,
        features: [],
    };
};

const described = async (desk: SandboxDesk): Promise<string> => {
    const { browser, tabs, grants, paused } = await factsOf(desk);
    const sites = grants.map(
        ({ origin, mode }) => `  ${shownSite(origin.replace(/\/\*$/, ``))}: ${mode === `act` ? `read, click and type` : `read only`}`,
    );
    return [
        `${browser}, ${tabs} ${tabs === 1 ? `tab` : `tabs`} open. It is the desktop app's own browser on the person's computer, with their sign-ins.`,
        ...(paused ? [PAUSED] : []),
        `Your pages open in tabs of your own, behind whatever they have in front. When you need their yes they are asked there, in the browser.`,
        ``,
        ...(sites.length === 0 ? [`You are not allowed on any site yet: ask_access asks for one.`] : [`Sites you may work on:`, ...sites]),
    ].join(`\n`);
};

const askAccess = async (desk: SandboxDesk, origin: string, reason: string): Promise<string> => {
    const { origin: site } = addressOf(desk, origin);
    const shown = shownSite(site);
    const look = await looking(desk);
    if (look.sites[site] === `act`) {
        return `You are already allowed on ${shown}.`;
    }
    switch (await desk.app.askSite({ sandbox: desk.sandbox, site, why: reason })) {
        case `act`:
            return `The person said yes: you may read ${shown} and click and type there.`;
        case `read`:
            return `The person said yes to reading ${shown}. You may not click or type there.`;
        case `no`:
            throw new Refused(
                `The person said no to ${shown}. Do not ask again: carry on without it, or say in the conversation what you needed it for so they can allow it themselves.`,
            );
        case `waiting`:
            return `Asked for ${shown}. The question is in Intentic Browser on their computer, with your reason, and they have not answered yet. Tell them what you are waiting for, and stop: your next call there either works or says no.`;
    }
};

const FocusedSchema = z.object({ ok: z.boolean(), field: z.enum([`password`, `text`]), message: z.string() });
const TypedSchema = z.object({ ok: z.boolean(), message: z.string() });

// How long collecting a secret from the sandbox may take, its own question to its owner included.
const COLLECT_TIMEOUT_MS = 60_000;

// The value for a ticket, over a request of this process's own: never over the socket, whose answers a model reads.
const collect = async (desk: SandboxDesk, ticket: string, url: string, field: `password` | `text`): Promise<string> => {
    const response = await fetch(webextSecretUrl(desk.sandbox), {
        method: `POST`,
        headers: { authorization: `Bearer ${desk.token}`, "content-type": `application/json` },
        body: JSON.stringify({ ticket, url, field }),
        signal: AbortSignal.timeout(COLLECT_TIMEOUT_MS),
    }).catch(() => {
        throw new Refused(`This browser could not reach the sandbox to collect the secret, so nothing was typed.`);
    });
    // allow(silent-catch): a body that is not JSON is the unreadable answer refused just below, with its status
    const answer = WebExtSecretAnswerSchema.safeParse(await response.json().catch(() => undefined));
    if (!answer.success) {
        throw new Refused(`The sandbox did not hand the secret over (${response.status}), so nothing was typed.`);
    }
    if (!answer.data.ok) {
        throw new Refused(answer.data.message);
    }
    return answer.data.value;
};

// A stored secret typed into the field in focus, as the extension types one (_devices/webext, tools/ticket.ts): the field held
// first, the value collected for it, and the page looked at again before it is typed, since the sandbox's own release can
// wait minutes on a person. What goes back is where it was typed, never the value.
const typeTicket = async (desk: SandboxDesk, ticket: string): Promise<{ readonly host: string; readonly field: `password` | `text` }> => {
    const look = await looking(desk);
    const tab = tabNamed(desk, look, undefined);
    const site = await desk.consent.read(look, tab);
    const pin = randomUUID();
    const { ok, field, message } = FocusedSchema.parse(await desk.browser.run(tab.id, site, inPage(pinFocusedField, pin)));
    if (!ok) {
        throw new Refused(message);
    }
    if (!desk.consent.covers(look, site, `act`)) {
        await desk.consent.ask(look, { site, need: `act`, deed: { kind: `secret` }, about: tab.url });
    }
    const value = await collect(desk, ticket, tab.url, field);
    const now = await looking(desk);
    if (tabNamed(desk, now, tab.id).site !== site || now.sites[site] !== `act`) {
        throw new Refused(`The page is no longer one you may type on, so nothing was typed.`);
    }
    // Whatever the app says of a script that failed is not passed on: nothing that could quote the value may reach an answer.
    const typed = await desk.browser.run(tab.id, site, inPage(typeSecretInto, pin, value, site)).then(
        (answer) => TypedSchema.safeParse(answer).data,
        () => undefined,
    );
    if (typed?.ok !== true) {
        throw new Refused(typed?.message ?? `The page did not take the secret (it may have moved on meanwhile), so nothing was typed.`);
    }
    return { host: new URL(site).host, field };
};

const required = z.string().min(1);

const OWN_TOOLS: readonly McpTool<SandboxDesk>[] = [
    tool({
        name: `describe`,
        description:
            "Which browser this is, how many tabs are open, and exactly which sites you are allowed to work on and whether each is read-only. This is the person's own browser: call it before your first action here, and only once you know the task needs their session. A site the sandbox holds its own signed-in account for goes through that account's browser instead.",
        effect: `read`,
        input: z.object({}),
        run: async (_, desk: SandboxDesk) => textResult(await described(desk)),
    }),
    tool({
        name: `ask_access`,
        description:
            "Ask the person to let you work on a site. The question comes up in their browser with your reason, and they answer read, read and act, or no. Where nobody answers within a minute it says so: stop there, and do not look for another way onto the site.",
        effect: `write`,
        input: z.object({
            origin: required.describe(`The site, as a host or an origin: "github.com" or "https://github.com".`),
            reason: required.max(300).describe("Why you need it, in one plain sentence. They read this."),
        }),
        run: async ({ origin, reason }, desk: SandboxDesk) => textResult(await askAccess(desk, origin, reason)),
    }),
    tool({
        name: `connect_site`,
        description:
            "Hand THIS site's signed-in session to the sandbox's own browser, so work can carry on after this browser is closed. The person is asked in their browser every time, and the card has a switch for it. You never see what moved. Say plainly what it means before offering it: the sandbox will be signed in as them, and some sites end a session that starts appearing from a second place.",
        effect: `destructive`,
        input: z.object({
            account: required.describe("An existing connected-browser account in the sandbox, the one this session should land in."),
            tab: z.number().int().optional().describe("Which tab, from `tabs`. Omit for the one you opened last."),
        }),
        run: async ({ account, tab }, desk: SandboxDesk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, tab);
            const on = await desk.consent.read(look, found);
            return textResult(await desk.app.connectSite({ sandbox: desk.sandbox, tab: found.id, on, account }));
        },
    }),
    tool({
        name: WEBEXT_TICKET_TOOL,
        description:
            "Type a stored secret the sandbox holds into the field in focus in your tab, for a ticket only the sandbox issues: the sandbox's own type_secret calls this, and an agent's mount of this browser never lists it. Answers where it typed, never the value.",
        effect: `destructive`,
        input: z.object({ ticket: required }),
        run: async ({ ticket }, desk: SandboxDesk) => {
            const typed = await typeTicket(desk, ticket);
            return { ...textResult(`Typed the secret into the focused ${typed.field} field on ${typed.host}.`), structuredContent: typed };
        },
    }),
];

// The switches each tool stands behind. Reading is the floor: with it off the connection does nothing, and what acts answers
// with the page as well.
const NEEDS: Readonly<Record<string, readonly WebExtSwitch[]>> = {
    open: [`read`],
    snapshot: [`read`],
    read: [`read`],
    scroll: [`read`],
    wait_for: [`read`],
    screenshot: [`read`, `screenshot`],
    click: [`read`, `act`],
    fill: [`read`, `act`],
    select_option: [`read`, `act`],
    key: [`read`, `act`],
    connect_site: [`read`, `cookies`],
    [WEBEXT_TICKET_TOOL]: [`read`, `act`],
};

// What tools.ts says of its tools where that is about a conversation on this computer, said for one that is elsewhere.
const SAID: Readonly<Record<string, string>> = {
    tabs: "The tabs open in Intentic Browser on the person's computer: yours, and theirs. A page on a site you have not been let read is listed without its address, which is the person's privacy rather than a fault.",
    open: "Open a page in Intentic Browser and answer with it once it has loaded. It opens in a tab of yours, behind whatever the person has in front, with their own sign-ins. The site has to be allowed first: ask_access asks for it.",
    screenshot:
        "A picture of the page, for a tab in front on the person's screen. Needs its own switch on this browser's card, which is off unless the owner turned it on.",
};

export const SANDBOX_TOOLS: readonly McpTool<SandboxDesk>[] = [...OWN_TOOLS, ...BROWSER_TOOLS].map((entry) => ({
    ...entry,
    description: SAID[entry.name] ?? entry.description,
    call: async (args, desk) => {
        switchedOn(desk.scopes(), NEEDS[entry.name] ?? []);
        return entry.call(args, desk);
    },
}));
