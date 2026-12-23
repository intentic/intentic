/* Every page of the demo a placeholder is drawn on, sub-tabs included: the ones seldom opened are where one stops matching. */
import { insidePath, page as pages, type PageLink } from "@intentic/sandbox-contract/app-routes";
import { DEMO_SANDBOX } from "../fixtures/demo-pages.ts";

export interface DemoSurface {
    readonly name: string;
    /** Its address inside the demo, from the base (`/s/demo/…`). */
    readonly path: string;
    /** The tabs and buttons pressed once there, by name and in order, for a place with no address of its own. */
    readonly press?: readonly string[];
    /** The service connected first, by its provider: some views stand only beside one, and the demo has neither. */
    readonly connect?: `komodo` | `posthog`;
    /** Drawn on a wide screen alone: a phone has no such page, or no such button. */
    readonly wide?: true;
}

const inDemo = (link: PageLink): string => insidePath(DEMO_SANDBOX, link);

// A settings section, or one of its parts by the query that opens it.
const HUB = [
    `overview`,
    `models`,
    `agent`,
    `agent?section=jobs`,
    `agent?section=instructions`,
    `agent?section=tools`,
    `agent?section=finishing`,
    `environment`,
    `secrets`,
    `extensions?view=browse`,
    `extensions?view=installed`,
    `access`,
    `access?section=bots`,
    `access?section=shared`,
    `access?section=sign-in`,
    `access?section=programs`,
    `access?section=allowed`,
    `roles`,
    `messages`,
    `map`,
    `data-protection`,
    `data-protection?step=places`,
    `data-protection?step=documents`,
    `privacy-shield`,
    `guardrails`,
    `retention`,
    `activity`,
    `activity?section=commands`,
    `activity?section=personal`,
    `audit`,
    `usage`,
    `usage?view=limits`,
    `ports`,
    `public`,
];
const ACCOUNT = [`profile`, `billing`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `keybindings`, `tokens`];
const VIEWS = [
    `run`,
    `inbox`,
    `asks`,
    `documentation`,
    `maintenance`,
    `workflows`,
    `issues`,
    `acceptance`,
    `activity`,
    `forge-inbox`,
    `automations`,
    `pipelines`,
    `approvals`,
];

// The settings drawn for most owners hold a few answers each; Advanced draws the rest, and nobody had looked at those
// pages waiting until 2026-12-23. The pages an address already opens Advanced (Agent's sections, Records') are not here.
const ADVANCED = [
    `overview`,
    `models`,
    `environment`,
    `secrets`,
    `extensions?view=browse`,
    `extensions?view=installed`,
    `access`,
    `access?section=shared`,
    `data-protection`,
    `data-protection?step=places`,
    `data-protection?step=documents`,
    `privacy-shield`,
    `guardrails`,
    `retention`,
    `activity`,
];

const named = (prefix: string, part: string): string => `${prefix}-${part.replace(/\?.*=/u, `-`)}`;
const hubPath = (part: string): string => {
    const [tab = ``, query] = part.split(`?`);
    return inDemo(pages.sandboxSettings(tab, query === undefined ? undefined : { query: Object.fromEntries(new URLSearchParams(query)) }));
};

const pressed = (name: string, link: PageLink, ...press: readonly string[]): DemoSurface => ({ name, path: inDemo(link), press });

export const DEMO_SURFACES: readonly DemoSurface[] = [
    { name: `agents`, path: inDemo(pages.agents()) },
    { name: `agent`, path: inDemo(pages.agent(`cnv_checkout_stripe`)) },
    { name: `workspace`, path: inDemo(pages.workspace()) },
    { name: `workspace-folder`, path: inDemo(pages.workspace(`api`)), wide: true },
    { name: `workspace-file`, path: inDemo(pages.workspace(`web/src/pricing/CheckoutPanel.tsx`)) },
    { name: `devices`, path: inDemo(pages.devices()) },
    { name: `devices-placement`, path: `${inDemo(pages.devices())}?view=placement` },
    { name: `browsers`, path: inDemo(pages.browsers()) },
    { name: `phones`, path: `${insidePath(DEMO_SANDBOX)}/phones` },
    { name: `messages`, path: `${insidePath(DEMO_SANDBOX)}/messages` },
    { name: `connections`, path: inDemo(pages.capabilities()) },
    { name: `connections-entry`, path: inDemo(pages.capabilities(`github`)) },
    ...HUB.map((part) => ({ name: named(`hub`, part), path: hubPath(part) })),
    ...ACCOUNT.map((part) => ({
        name: named(`account`, part),
        path: `${insidePath(DEMO_SANDBOX)}/account/${part}`,
        ...(part === `keybindings` ? { wide: true as const } : {}),
    })),
    ...VIEWS.map((view) => ({ name: named(`view`, view), path: inDemo(pages.extension(view)) })),
    // The build of Deployments the demo carries has a board per connection, by its name.
    { name: `view-deployments`, path: inDemo(pages.extension(`deployments`, `komodo`)), connect: `komodo` },
    { name: `view-product-health`, path: inDemo(pages.extension(`product-health`)), connect: `posthog` },
    // Last, since a level picked on a page stays picked: every page above is drawn as it is first met.
    ...ADVANCED.map((part) => ({ name: `${named(`hub`, part)}-advanced`, path: hubPath(part), press: [`Advanced`] })),
    pressed(`connections-advanced`, pages.capabilities(), `Advanced`),
    pressed(`connections-entry-advanced`, pages.capabilities(`github`), `Advanced`),
    { name: `account-appearance-advanced`, path: `${insidePath(DEMO_SANDBOX)}/account/appearance`, press: [`Advanced`] },
    { name: `account-notifications-advanced`, path: `${insidePath(DEMO_SANDBOX)}/account/notifications`, press: [`Advanced`] },
    pressed(`hub-map-detailed`, pages.sandboxSettings(`map`), `Detailed`),
    ...[`Access`, `Runs on`, `What it is told`].map((tab) =>
        pressed(`hub-roles-${tab.toLowerCase().replaceAll(` `, `-`)}`, pages.sandboxSettings(`roles`), tab),
    ),
    { name: `view-documentation-group`, path: `${inDemo(pages.extension(`documentation`))}?repo=web&doc=group:selling` },
    { name: `view-documentation-part`, path: `${inDemo(pages.extension(`documentation`))}?repo=web&doc=part:checkout` },
    pressed(`view-automations-list`, pages.extension(`automations`), `List`),
    pressed(`view-maintenance-everything`, pages.extension(`maintenance`), `Everything`),
    // A folder's own panel, behind the cog on its tile at home, which has a button of its own once a file is open.
    ...[`Git`, `Docs`, `Maintenance`].map((tab) => ({
        ...pressed(`folder-${tab.toLowerCase()}`, pages.workspace(`README.md`), `Show home`, `Manage`, tab),
        wide: true as const,
    })),
];
