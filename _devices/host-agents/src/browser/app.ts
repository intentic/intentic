import { z } from "zod";

// INTENTIC BROWSER AS THE AGENTS HERE REACH IT: the desktop app's own window onto the web (`_editor/desktop-app`,
// src/browser/agent_access.rs), asked over the channel the app started this process with. The app keeps the tabs and what the
// person allowed for good; this side only puts its answers into shapes.

// What a yes covers on a site: its pages read, or read and acted on.
export type Need = `read` | `act`;

const TabSchema = z.object({
    id: z.number().int(),
    url: z.string(),
    // The page's own origin, `https://github.com`; nothing where the tab holds no web page.
    site: z.string().nullable(),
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
    // A new tab in the window that shows `folder`, answered once its page has loaded.
    readonly open: (folder: string, url: string) => Promise<Tab>;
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
    };
};
