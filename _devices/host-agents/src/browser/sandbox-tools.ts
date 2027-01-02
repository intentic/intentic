import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { inPage } from "@intentic/browser/actions";
import { pinFocusedField, typeSecretInto } from "@intentic/browser/in-page";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import {
    WEBEXT_TICKET_TOOL,
    WEBEXT_UPLOAD_TOOL,
    WEBEXT_USER_SCRIPTS_FEATURE,
    type WebExtFacts,
    type WebExtScopes,
    WebExtSecretAnswerSchema,
    webextSecretUrl,
    type WebExtSwitch,
} from "@intentic/sandbox-contract/webext";
import { z } from "zod";
import { listed } from "./activity.js";
import type { AppForSandboxes } from "./app.js";
import { PAUSED, Refused } from "./consent.js";
import { switchedOn } from "./sandbox-consent.js";
import { FILE_TOOLS } from "./sandbox-files.js";
import { SCRIPT_TOOLS } from "./sandbox-scripts.js";
import { accountOf, originOf, shownSite } from "./site.js";
import { addressOf, BROWSER_TOOLS, type Desk, looking, tabNamed } from "./tools.js";

// WHAT A SANDBOX'S AGENT CAN DO IN INTENTIC BROWSER: everything an agent of this computer can (tools.ts), under the switches
// on the sandbox's card, and what the extension's agents have beside it: `describe` and `ask_access`, since their person is
// elsewhere, a site's sign-in handed over or lent, files both ways (sandbox-files.ts), scripts (sandbox-scripts.ts), and one
// site's whole job in a call, which the process around this one brings (SandboxTool).

// What one call from a sandbox works with. One desk per sandbox: its agents share the tabs they open, as they share the
// extension's window.
export interface SandboxDesk extends Desk {
    // The sandbox's own address, and the token this browser says itself by there.
    readonly sandbox: string;
    readonly token: string;
    readonly app: AppForSandboxes;
    readonly scopes: () => WebExtScopes;
    // `Intentic app 1.468 on Windows`.
    readonly called: string;
    // What the sandbox is called: its own word for it, else the one it was paired under, else its host.
    readonly name: () => string;
    // When the person last let its agents try scripts on a site, by site.
    readonly tries: Map<string, number>;
}

// A tool of a sandbox's, with the switches it stands behind.
export interface SandboxTool {
    readonly tool: McpTool<SandboxDesk>;
    readonly needs: readonly WebExtSwitch[];
}

/** What this browser says of itself to a sandbox. */
export const factsOf = async (desk: SandboxDesk): Promise<WebExtFacts> => {
    const { paused, sites, tabs } = await desk.browser.look();
    return {
        browser: desk.called,
        tabs: tabs.length,
        // By their addresses, which is all a sandbox can read: one allowed with another account is none of these.
        grants: Object.entries(sites)
            .filter(([site]) => accountOf(site) === undefined)
            .map(([site, mode]) => ({ origin: `${site}/*`, mode })),
        paused,
        features: [WEBEXT_USER_SCRIPTS_FEATURE],
    };
};

const described = async (desk: SandboxDesk): Promise<string> => {
    const { paused, sites: allowed, tabs } = await desk.browser.look();
    const sites = Object.entries(allowed).map(([site, mode]) => `  ${shownSite(site)}: ${mode === `act` ? `read, click and type` : `read only`}`);
    return [
        `${desk.called}, ${tabs.length} ${tabs.length === 1 ? `tab` : `tabs`} open. It is the desktop app's own browser on the person's computer, with their sign-ins.`,
        ...(paused ? [PAUSED] : []),
        `Your pages open in tabs of your own, behind whatever they have in front. When you need their yes they are asked there, in the browser.`,
        ``,
        ...(sites.length === 0 ? [`You are not allowed on any site yet: ask_access asks for one.`] : [`Sites you may work on:`, ...sites]),
        // As the extension says it, and only once the card lets it.
        ...(desk.scopes().scripts === `on`
            ? [`Scripts: on. You can write user scripts that the person installs here (script_try, script_install; \`scripts\` lists them).`]
            : []),
    ].join(`\n`);
};

const askAccess = async (desk: SandboxDesk, origin: string, reason: string, account: string | undefined): Promise<string> => {
    const { origin: site } = addressOf(desk, origin);
    const shown = account === undefined ? shownSite(site) : `${shownSite(site)} (${account})`;
    const look = await looking(desk);
    if (
        (account === undefined && look.sites[site] === `act`) ||
        Object.entries(look.sites).some(([held, mode]) => mode === `act` && originOf(held) === site && accountOf(held) === account)
    ) {
        return `You are already allowed on ${shown}.`;
    }
    switch (await desk.app.askSite({ sandbox: desk.sandbox, site, why: reason, ...(account === undefined ? {} : { account }) })) {
        case `act`:
            return `The person said yes: you may read ${shown} and click and type there.`;
        case `read`:
            return `The person said yes to reading ${shown}. You may not click or type there.`;
        case `no`:
            throw new Refused(
                `The person said no to ${shown}. Do not ask again: carry on without it, or say in the conversation what you needed it for so they can allow it themselves.`,
            );
        case `waiting`:
            return `Asked for ${shown}. The question is in the Intentic app's browser on their computer, with your reason, and they have not answered yet. Tell them what you are waiting for, and stop: your next call there either works or says no.`;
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
    // a body that is not JSON is the unreadable answer refused just below, with its status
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
    const typed = await desk.browser.run(tab.id, site, inPage(typeSecretInto, pin, value, originOf(site))).then(
        (answer) => TypedSchema.safeParse(answer).data,
        () => undefined,
    );
    if (typed?.ok !== true) {
        throw new Refused(typed?.message ?? `The page did not take the secret (it may have moved on meanwhile), so nothing was typed.`);
    }
    return { host: new URL(originOf(site)).host, field };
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
            account: required
                .optional()
                .describe("Only for a tab `tabs` lists as signed in with another account of the person's: that account's name. A yes to a site covers no other account."),
        }),
        run: async ({ origin, reason, account }, desk: SandboxDesk) => textResult(await askAccess(desk, origin, reason, account)),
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
        name: `lend_site`,
        description:
            "Borrow a sandbox account's sign-in for THIS site into this browser, so the owner can finish a step no remote browser can do: a passkey, a hardware security key, an SSO or a bank that checks the device. Needs the owner's click every time, and the same switch as connect_site. Reach for this when you are stuck on such a step, not as a shortcut, and tell them to hand the session back with connect_site when they are done, or the sandbox keeps the older one.",
        effect: `destructive`,
        input: z.object({
            account: required.describe("The connected-browser account in the sandbox whose session should be borrowed."),
            tab: z.number().int().optional().describe("Which tab, from `tabs`. Omit for the one you opened last."),
        }),
        run: async ({ account, tab }, desk: SandboxDesk) => {
            const look = await looking(desk);
            const found = tabNamed(desk, look, tab);
            const on = await desk.consent.read(look, found);
            return textResult(await desk.app.lendSite({ sandbox: desk.sandbox, tab: found.id, on, account }));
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
    lend_site: [`read`, `cookies`],
    // By an address rather than a ref it needs `act` as well, which the tool asks for itself.
    save_media: [`read`],
    [WEBEXT_UPLOAD_TOOL]: [`read`, `act`],
    // What turns a script off, removes it or reads its log needs no switch; turning one on again asks for it itself.
    scripts: [`scripts`],
    script_try: [`read`, `act`, `scripts`],
    script_install: [`scripts`],
    script_update: [`scripts`],
    [WEBEXT_TICKET_TOOL]: [`read`, `act`],
};

// What tools.ts says of its tools where that is about a conversation on this computer, said for one that is elsewhere.
const SAID: Readonly<Record<string, string>> = {
    tabs: "The tabs open in the Intentic app's browser on the person's computer: yours, and theirs. A page on a site you have not been let read is listed without its address, which is the person's privacy rather than a fault. One signed in with another account of theirs says so, and is asked about by itself.",
    open: "Open a page in the Intentic app's browser and answer with it once it has loaded. It opens in a tab of yours, behind whatever the person has in front, with their own sign-ins. The site has to be allowed first: ask_access asks for it.",
    screenshot:
        "A picture of the page, for a tab in front on the person's screen. Needs its own switch on this browser's card, which is off unless the owner turned it on.",
};

const HELD: readonly SandboxTool[] = [...OWN_TOOLS, ...FILE_TOOLS, ...SCRIPT_TOOLS, ...BROWSER_TOOLS].map((entry) => ({
    tool: { ...entry, description: SAID[entry.name] ?? entry.description },
    needs: NEEDS[entry.name] ?? [],
}));

/** Every tool of a sandbox's agent, `more` among them: behind its switches, and each call of it told to the app. */
export const sandboxTools = (more: readonly SandboxTool[], log: (line: string) => void): readonly McpTool<SandboxDesk>[] =>
    [...HELD, ...more].map(({ tool: entry, needs }) =>
        listed(
            {
                ...entry,
                call: async (args, desk) => {
                    switchedOn(desk.scopes(), needs);
                    return entry.call(args, desk);
                },
            },
            (desk, act) => {
                void desk.browser
                    .did({ ...act, sandbox: desk.sandbox })
                    .catch((error: Error) => log(`browser: a call was not listed: ${errorMessage(error)}`));
            },
        ),
    );
