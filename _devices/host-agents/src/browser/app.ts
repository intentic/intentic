import { z } from "zod";
import type { Act } from "./activity.js";
import type { Deed } from "./consent.js";

// INTENTIC BROWSER AS THE AGENTS HERE REACH IT: the desktop app's own window onto the web (`_editor/desktop-app`,
// src/browser/agent_access.rs), asked over the channel the app started this process with. The app keeps the tabs and what the
// person allowed for good; this side only puts its answers into shapes.

// What a yes covers on a site: its pages read, or read and acted on.
export type Need = `read` | `act`;

const TabSchema = z.object({
    id: z.number().int(),
    url: z.string(),
    // The page's own origin, `https://github.com`; nothing where the tab holds no web page. Signed in with another account of
    // the person's, it is another site (site.ts): `https://github.com #3 Work`.
    site: z.string().nullable(),
    // What they call that account.
    account: z.string().nullish(),
    title: z.string().nullish(),
    loading: z.boolean(),
    // An agent opened it: only such a tab is ever sent elsewhere or closed.
    agent: z.boolean(),
    // In front in its window.
    front: z.boolean().optional(),
});
export type Tab = z.infer<typeof TabSchema>;

const LookSchema = z.object({
    paused: z.boolean(),
    // What the person allowed for good, by site.
    sites: z.record(z.string(), z.enum([`read`, `act`])),
    tabs: z.array(TabSchema),
});
export type Look = z.infer<typeof LookSchema>;

const PictureSchema = z.object({ jpeg: z.string() });

// Asks the app one thing and answers what it said, or throws its words for why not.
export type AskApp = (body: Readonly<Record<string, unknown>>) => Promise<unknown>;

export interface AppBrowser {
    readonly look: () => Promise<Look>;
    // A new tab in the window that shows `folder`, or where the person browses for no folder, answered once its page has
    // loaded.
    readonly open: (folder: string | undefined, url: string) => Promise<Tab>;
    readonly go: (tab: number, url: string) => Promise<Tab>;
    // The tab once whatever was just done to it has loaded.
    readonly settle: (tab: number) => Promise<Tab>;
    // The value of an expression in the tab's page, which is refused where the page no longer stands on `site`.
    readonly run: (tab: number, site: string, script: string) => Promise<unknown>;
    // What the tab shows, as base64 JPEG; refused for a tab that is not in front.
    readonly picture: (tab: number, site: string) => Promise<string>;
    readonly close: (tab: number) => Promise<void>;
    // Keeps the person's yes for every agent here and every conversation after.
    readonly allow: (site: string, mode: Need) => Promise<void>;
    // One call an agent made here, for the list the person reads: whose agent, by its sandbox or by the harness's name.
    readonly did: (act: Act & ({ readonly sandbox: string } | { readonly by: string })) => Promise<void>;
}

export const appBrowser = (ask: AskApp): AppBrowser => {
    const tab = async (body: Readonly<Record<string, unknown>>): Promise<Tab> => TabSchema.parse(await ask(body));
    return {
        look: async () => LookSchema.parse(await ask({ do: `look` })),
        open: (folder, url) => tab({ do: `open`, folder, url }),
        go: (id, url) => tab({ do: `go`, tab: id, url }),
        settle: (id) => tab({ do: `settle`, tab: id }),
        run: (id, on, script) => ask({ do: `run`, tab: id, on, script }),
        picture: async (id, on) => PictureSchema.parse(await ask({ do: `picture`, tab: id, on })).jpeg,
        close: async (id) => {
            await ask({ do: `close`, tab: id });
        },
        allow: async (site, mode) => {
            await ask({ do: `allow`, site, mode });
        },
        did: async (act) => {
            await ask({ do: `did`, ...act });
        },
    };
};

// WHAT ONLY THE APP CAN DO FOR A SANDBOX'S AGENTS: ask the person, who is at this computer and not in the sandbox's chat,
// and keep which sandboxes this browser is paired with (src/browser/sandboxes.rs, src/browser/asking.rs).

// `waiting`: nobody answered in the time a call may wait. A question about a site stays up after that; one about a single
// action is taken down with the call that asked it.
const SiteAnswerSchema = z.object({ answer: z.enum([`read`, `act`, `no`, `waiting`]) });
export type SiteAnswer = z.infer<typeof SiteAnswerSchema>[`answer`];
const YesAnswerSchema = z.object({ answer: z.enum([`yes`, `no`, `waiting`]) });
export type YesAnswer = z.infer<typeof YesAnswerSchema>[`answer`];
const MessageSchema = z.object({ message: z.string() });

// USER SCRIPTS AS THE APP KEEPS THEM (src/browser/scripts.rs): it runs them, with this process and the sandbox gone too, so
// it holds them, their logs and the question about each.

// A script as the person is asked about it: what its header asks for, and its whole text.
export interface ScriptAsked {
    readonly name: string;
    readonly version: string;
    readonly description: string;
    readonly matches: readonly string[];
    readonly excludes: readonly string[];
    // The sites it runs on, as origins.
    readonly sites: readonly string[];
    // The hosts its header names beside them, which no engine here holds it to.
    readonly connects: readonly string[];
    readonly runAt: string;
    readonly source: string;
    readonly hash: string;
    // Where the file is in the sandbox, for the person to see.
    readonly from?: string | undefined;
}

const HeldScriptSchema = z.object({
    id: z.string(),
    name: z.string(),
    version: z.string(),
    hash: z.string(),
    sites: z.array(z.string()),
    // Whether this sandbox installed it, and who did.
    mine: z.boolean(),
    by: z.string(),
    // Why it is not running; nothing while it is.
    stopped: z.object({ why: z.enum([`person`, `agent`, `paused`, `site`, `readOnly`]), site: z.string().nullish() }).nullish(),
});
export type HeldScript = z.infer<typeof HeldScriptSchema>;
const ScriptsSchema = z.object({
    scripts: z.array(HeldScriptSchema),
    // What this sandbox asked for and the person has not answered.
    waiting: z.array(z.object({ name: z.string(), hash: z.string(), update: z.boolean() })),
});
export type HeldScripts = z.infer<typeof ScriptsSchema>;

const LogSchema = z.object({
    log: z.array(z.object({ at: z.number(), level: z.string(), text: z.string(), page: z.string() })),
});
export type ScriptLine = z.infer<typeof LogSchema>[`log`][number];

export interface AppForSandboxes {
    // Whether agents may work on `site`, by its origin, asked with the agent's own reason: as the person usually is there, or
    // signed in with the `account` they call that.
    readonly askSite: (ask: {
        readonly sandbox: string;
        readonly site: string;
        readonly why: string;
        readonly account?: string;
    }) => Promise<SiteAnswer>;
    // One action on a site already allowed, asked for this once.
    readonly askDeed: (ask: { readonly sandbox: string; readonly site: string; readonly about: string; readonly deed: Deed }) => Promise<YesAnswer>;
    // Hands the site's sign-in to an account of the sandbox, on a yes of its own. The cookies go from the app to the sandbox
    // and are never seen here; what comes back is the sandbox's sentence.
    readonly connectSite: (ask: { readonly sandbox: string; readonly tab: number; readonly on: string; readonly account: string }) => Promise<string>;
    // The reverse: the account's sign-in for that site lent to this browser, on a yes of its own, and as unseen here.
    readonly lendSite: (ask: { readonly sandbox: string; readonly tab: number; readonly on: string; readonly account: string }) => Promise<string>;
    readonly scripts: (sandbox: string) => Promise<HeldScripts>;
    // A script to install, or in the place of the installed one `replaces`: only the person's own click does either.
    readonly askScript: (ask: { readonly sandbox: string; readonly script: ScriptAsked; readonly replaces?: string }) => Promise<YesAnswer>;
    readonly turnScript: (ask: { readonly sandbox: string; readonly id: string; readonly on: boolean }) => Promise<void>;
    readonly removeScript: (ask: { readonly sandbox: string; readonly id: string }) => Promise<void>;
    // What it logged, newest first.
    readonly scriptLog: (ask: { readonly sandbox: string; readonly id: string; readonly clear: boolean }) => Promise<readonly ScriptLine[]>;
    // Runs `sources` one after another in a world of the sandbox's own on a page standing on `on`: what the last came to.
    readonly tryScript: (ask: {
        readonly sandbox: string;
        readonly tab: number;
        readonly on: string;
        readonly sources: readonly string[];
    }) => Promise<unknown>;
    // A pairing code redeemed, for the app to keep; or why it was not.
    readonly paired: (pairing: { readonly url: string; readonly token: string; readonly name?: string | undefined }) => Promise<void>;
    readonly notPaired: (url: string, why: string) => Promise<void>;
    // The sandbox no longer knows this browser.
    readonly unpaired: (url: string) => Promise<void>;
    // How the connection to it stands, and what its owner calls it once it has said.
    readonly link: (link: { readonly url: string; readonly state: `open` | `connecting`; readonly name?: string | undefined }) => Promise<void>;
}

export const appForSandboxes = (ask: AskApp): AppForSandboxes => {
    const tell = async (body: Readonly<Record<string, unknown>>): Promise<void> => {
        await ask(body);
    };
    return {
        askSite: async (asked) => SiteAnswerSchema.parse(await ask({ do: `askSite`, ...asked })).answer,
        askDeed: async (asked) => YesAnswerSchema.parse(await ask({ do: `askDeed`, ...asked })).answer,
        connectSite: async (asked) => MessageSchema.parse(await ask({ do: `connectSite`, ...asked })).message,
        lendSite: async (asked) => MessageSchema.parse(await ask({ do: `lendSite`, ...asked })).message,
        scripts: async (sandbox) => ScriptsSchema.parse(await ask({ do: `scripts`, sandbox })),
        askScript: async (asked) => YesAnswerSchema.parse(await ask({ do: `askScript`, ...asked })).answer,
        turnScript: (asked) => tell({ do: `turnScript`, ...asked }),
        removeScript: (asked) => tell({ do: `removeScript`, ...asked }),
        scriptLog: async (asked) => LogSchema.parse(await ask({ do: `scriptLog`, ...asked })).log,
        tryScript: (asked) => ask({ do: `tryScript`, ...asked }),
        paired: (pairing) => tell({ do: `paired`, ...pairing }),
        notPaired: (url, why) => tell({ do: `notPaired`, url, why }),
        unpaired: (url) => tell({ do: `unpaired`, url }),
        link: (link) => tell({ do: `link`, ...link }),
    };
};
