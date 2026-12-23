import { STATE_DIR } from "@intentic/constants";
// Documents agents wrote for acme-shop: a published set at `<repo>/docs/architecture/**` and `<repo>/docs/guide/**`, a
// draft at `.intentic/config/docs/<repo>/**`. `web` is published (a map in groups, two guides, one page marked stale);
// `api` is staged, generated but unread. No run manifest: an in-flight run would make the extension try to advance it.

const ARCHITECTURE = `docs/architecture`;
const GUIDE = `docs/guide`;
const STAGING = `${STATE_DIR}/config/docs`;

// What a page carries before becoming a README; exists only so the fixture can build the page and index from one
// source.
interface PageDoc {
    readonly dir: string;
    readonly oneLiner: string;
    readonly keyFiles: readonly { readonly path: string; readonly line?: number; readonly what: string }[];
}

const WEB_REV = `4f1c8ab2d9e6f0713c5a8b47d1e2f9c0a6b3d84e`;
const API_REV = `9b2d10e4c7a1f3b85d6e0c29a4f7b1d3e8c05a26`;

const WEB_REPO_DOC = (generatedAt: number): string =>
    `${JSON.stringify(
        {
            repo: `web`,
            title: `How the shop fits together`,
            start: [`run-the-tests`],
            groups: [
                { id: `pages`, name: `Pages`, asks: `What a customer sees`, place: `left`, accent: `1` },
                { id: `selling`, name: `Selling`, asks: `How a click becomes a sale`, place: `center`, accent: `2` },
                { id: `outside`, name: `Outside`, asks: `What it relies on`, place: `right`, accent: `5` },
                { id: `checks`, name: `Checks`, asks: `What must pass first`, place: `base`, accent: `4` },
            ],
            components: [
                {
                    id: `storefront`,
                    group: `pages`,
                    name: `Pricing page`,
                    oneLiner: `Three plans, and the button that starts a subscription.`,
                    facts: [`Prices come from Stripe, so a change there is live without a deploy.`],
                    tasks: [`change-a-price`],
                    packages: [`src/pricing`],
                },
                {
                    id: `checkout`,
                    group: `selling`,
                    name: `Checkout`,
                    oneLiner: `Asks for a payment page and sends the customer there.`,
                    facts: [`No card number ever passes through this code.`],
                    packages: [`src/lib`],
                },
                {
                    id: `shop-api`,
                    group: `outside`,
                    name: `Shop API`,
                    oneLiner: `Our own service, in the api repository.`,
                    packages: [],
                },
                {
                    id: `stripe`,
                    group: `outside`,
                    name: `Stripe`,
                    oneLiner: `Takes the card on a page of its own.`,
                    packages: [],
                },
                {
                    id: `suite`,
                    group: `checks`,
                    name: `Test suite`,
                    oneLiner: `Buys a plan in a real browser before every deploy.`,
                    facts: [`Every test waits for the plans to load before it clicks.`],
                    tasks: [`run-the-tests`],
                    packages: [`tests`],
                },
            ],
            wires: [
                [`pages`, `starts a sale in`, `selling`],
                [`selling`, `asks`, `outside`],
                [`storefront`, `asks for a payment page`, `checkout`],
                [`storefront`, `reads the plans from`, `shop-api`],
                [`checkout`, `opens a sale at`, `shop-api`],
                [`shop-api`, `takes payment through`, `stripe`],
                [`suite`, `buys a plan on`, `storefront`],
            ],
            provenance: { generatedAt, sourceRev: WEB_REV, model: `claude-opus-5` },
        },
        undefined,
        2,
    )}\n`;

const WEB_GUIDES: readonly { readonly id: string; readonly title: string; readonly oneLiner: string; readonly body: string }[] = [
    {
        id: `run-the-tests`,
        title: `Run the tests`,
        oneLiner: `Check that a customer can still buy a plan.`,
        body: `1. Start the shop: \`pnpm dev\`.
2. In a second terminal, run \`pnpm test\`.
3. Open the report it names if a test fails. It holds a picture of every step.

## Good to know

- The tests use Stripe's test card, so nothing is charged.
- A test that clicks a plan must wait for the prices to load first.`,
    },
    {
        id: `change-a-price`,
        title: `Change a price`,
        oneLiner: `Prices live in Stripe, so this needs no code.`,
        body: `1. Open the product in Stripe and add the new price.
2. Copy its price id into \`src/pricing/plans.ts\`.
3. Reload the pricing page. The new amount is there.

## Good to know

- People who already subscribe keep their old price until you move them.`,
    },
];

const WEB_PAGES: readonly { readonly dir: string; readonly doc: PageDoc; readonly prose: string }[] = [
    {
        dir: `src/pricing`,
        doc: {
            dir: `src/pricing`,
            oneLiner: `The three plans, and the button that starts a subscription.`,
            keyFiles: [
                { path: `src/pricing/PricingPage.tsx`, what: `The page itself: fetches the plans, renders the three cards.` },
                { path: `src/pricing/CheckoutPanel.tsx`, line: 27, what: `The Growth card's call to action, where a sale begins.` },
                { path: `src/pricing/plans.ts`, what: `Plan names and the price ids they map to.` },
            ],
        },
        prose: `# The storefront

The pricing page is the only page in this repository a customer is ever sent a link to, and everything else here
exists to make its one button work.

## What it does

Fetches the plan list from the API, renders a card per plan, and marks Growth as the recommended one. Pressing a
card's call to action asks \`src/lib\` for a checkout session and sends the browser to the URL it returns.

## What to read first

\`PricingPage.tsx\` top to bottom: it is short, and the fetch at the top explains the loading state that every
test here has to wait for. \`CheckoutPanel.tsx\` is where the button lives; it is the file most likely to be
different by the time you read this.

## Worth knowing

Prices are never rendered from a constant. \`plans.ts\` maps a plan name to a Stripe **price id** and the amount
comes back with the plan, so a price change in Stripe is live here without a deploy, and a plan missing from
Stripe renders as a card with no price rather than as an error.
`,
    },
    {
        dir: `src/lib`,
        doc: {
            dir: `src/lib`,
            oneLiner: `The thin client between the pages and our own API.`,
            keyFiles: [
                { path: `src/lib/checkout.ts`, what: `Creates a checkout session and redirects to it.` },
                { path: `src/lib/api.ts`, what: `fetch() with the base URL, credentials and error shape applied once.` },
            ],
        },
        prose: `# Checkout

Two files, one job: turn "the visitor chose Growth" into "the visitor is on Stripe's payment page".

## What it does

\`checkout.ts\` posts the chosen price id to \`/checkout/session\` and navigates to the URL that comes back.
\`api.ts\` is the only place a base URL, a credentials mode or an error shape is written down, so no page has to
know how to talk to the API.

## Worth knowing

Nothing here handles a card, and nothing here holds a Stripe key. The session is created by the API: this
repository's whole part in taking money is one POST and one redirect, which is the reason a compromise of the
storefront cannot leak a payment.
`,
    },
    {
        dir: `tests`,
        doc: {
            dir: `tests`,
            oneLiner: `The end-to-end checks that guard the path to a sale.`,
            keyFiles: [
                { path: `tests/checkout.spec.ts`, what: `Buying a plan, end to end, against a test-mode Stripe.` },
                { path: `tests/signup.spec.ts`, what: `Creating an account, the suite's historically flaky one.` },
            ],
        },
        prose: `# The test suite

Playwright, two specs, run on every push and before every deploy.

## What it does

\`checkout.spec.ts\` walks the sale: load the pricing page, press Growth, pay with Stripe's test card, assert the
subscription is active. \`signup.spec.ts\` does the same for account creation.

## Worth knowing

Both specs must wait for the plan fetch before clicking anything. \`signup.spec.ts\` has been quarantined twice
for exactly this and is the reason the fixture waits on a rendered price rather than a timeout.
`,
    },
];

// In a real repo, `intentic-docs check` generates this from the READMEs and package graph; here it's authored by hand,
// but every field is what that tool would compute.
const WEB_INDEX = (generatedAt: number): string =>
    `${JSON.stringify(
        {
            repo: `web`,
            generatedAt,
            entries: [
                {
                    dir: `src/pricing`,
                    oneLiner: WEB_PAGES[0]?.doc.oneLiner,
                    component: `storefront`,
                    anchors: WEB_PAGES[0]?.doc.keyFiles,
                    files: 5,
                    loc: 1120,
                    hasTests: false,
                    readmeRev: WEB_REV,
                    updatedAt: generatedAt,
                    // The one page marked stale: the fleet board is editing this directory right now.
                    stale: true,
                    reason: `3 commits have touched this package since its README was written`,
                    behind: 3,
                },
                {
                    dir: `src/lib`,
                    oneLiner: WEB_PAGES[1]?.doc.oneLiner,
                    component: `checkout`,
                    anchors: WEB_PAGES[1]?.doc.keyFiles,
                    files: 3,
                    loc: 640,
                    hasTests: false,
                    readmeRev: WEB_REV,
                    updatedAt: generatedAt,
                    stale: false,
                    behind: 0,
                },
                {
                    dir: `tests`,
                    oneLiner: WEB_PAGES[2]?.doc.oneLiner,
                    component: `suite`,
                    anchors: WEB_PAGES[2]?.doc.keyFiles,
                    files: 3,
                    loc: 660,
                    hasTests: true,
                    readmeRev: WEB_REV,
                    updatedAt: generatedAt,
                    stale: false,
                    behind: 0,
                },
            ],
            edges: [
                { from: `src/pricing`, to: `src/lib`, dev: false },
                { from: `tests`, to: `src/pricing`, dev: true },
            ],
            guides: WEB_GUIDES.map(({ id, title, oneLiner }) => ({ id, title, oneLiner })),
            orphans: [],
            undocumented: [],
        },
        undefined,
        2,
    )}\n`;

const API_REPO_DOC = (generatedAt: number): string =>
    `${JSON.stringify(
        {
            repo: `api`,
            title: `How the shop's API fits together`,
            components: [
                {
                    id: `http`,
                    name: `Routes`,
                    oneLiner: `Every address the shop and Stripe can call.`,
                    facts: [`Stripe repeats a call until it is answered, so each must be safe to run twice.`],
                    packages: [`src/routes`],
                    accent: `1`,
                },
                {
                    id: `data`,
                    name: `Database`,
                    oneLiner: `Orders, people and subscriptions.`,
                    facts: [`A deleted person is only marked, so every read must leave them out.`],
                    packages: [`src/db`],
                    accent: `3`,
                },
            ],
            wires: [[`http`, `reads and writes`, `data`]],
            provenance: { generatedAt, sourceRev: API_REV, model: `claude-opus-5` },
        },
        undefined,
        2,
    )}\n`;

const API_PAGES: readonly { readonly dir: string; readonly doc: PageDoc; readonly prose: string }[] = [
    {
        dir: `src/routes`,
        doc: {
            dir: `src/routes`,
            oneLiner: `Every route the storefront and Stripe can call.`,
            keyFiles: [
                { path: `src/routes/checkout.ts`, what: `Creates checkout sessions, and receives Stripe's webhooks.` },
                { path: `src/routes/users.ts`, what: `Sign-up, sign-in, and retiring an account.` },
            ],
        },
        prose: `# The HTTP surface

Two route files, and one rule that runs before both of them: a request either carries a session cookie or a
Stripe signature, and anything else is refused at the edge.

## What it does

\`checkout.ts\` creates a checkout session for a price id, and handles the \`checkout.session.completed\` webhook
that follows a successful payment. \`users.ts\` covers the account lifecycle.

## Worth knowing

Stripe retries a webhook until it is acknowledged, so the completion handler is written to be safe to run twice:
it keys on the event id and does nothing the second time. That is not defensive programming: it is the
documented contract, and a handler that ignores it double-charges nobody but does create two subscriptions.
`,
    },
    {
        dir: `src/db`,
        doc: {
            dir: `src/db`,
            oneLiner: `Where orders, users and subscriptions are kept.`,
            keyFiles: [
                { path: `src/db/schema.ts`, what: `The tables, and the soft-delete column every read filters on.` },
                { path: `src/db/migrations.ts`, what: `Ordered migrations, the only way the schema is allowed to change.` },
            ],
        },
        prose: `# The database

Postgres, reached through Drizzle, with the schema in one file.

## What it does

\`schema.ts\` declares every table and is the closest thing this product has to a data dictionary.
\`migrations.ts\` is an ordered list; nothing changes the schema except a migration in it.

## Worth knowing

\`users\` is soft-deleted: rows are stamped with \`deleted_at\` rather than removed, and \`liveUsers()\` is the
only read that has the filter built in. A query written by hand against \`users\` will include retired accounts
unless it repeats that filter, which is the mistake this page exists to prevent.
`,
    },
];

const API_INDEX = (generatedAt: number): string =>
    `${JSON.stringify(
        {
            repo: `api`,
            generatedAt,
            entries: [
                {
                    dir: `src/routes`,
                    oneLiner: API_PAGES[0]?.doc.oneLiner,
                    component: `http`,
                    anchors: API_PAGES[0]?.doc.keyFiles,
                    files: 6,
                    loc: 890,
                    hasTests: true,
                    readmeRev: API_REV,
                    updatedAt: generatedAt,
                    stale: false,
                    behind: 0,
                },
                {
                    dir: `src/db`,
                    oneLiner: API_PAGES[1]?.doc.oneLiner,
                    component: `data`,
                    anchors: API_PAGES[1]?.doc.keyFiles,
                    files: 4,
                    loc: 520,
                    hasTests: false,
                    readmeRev: API_REV,
                    updatedAt: generatedAt,
                    stale: false,
                    behind: 0,
                },
            ],
            edges: [{ from: `src/routes`, to: `src/db`, dev: false }],
            orphans: [],
            undocumented: [],
        },
        undefined,
        2,
    )}\n`;

// One page, one README file; `doc` isn't written separately, a real tool reads the one-liner and anchors back out of
// the README. One-liner sits under the heading; anchors become a `## Key files` section with package-relative links.
const pageFiles = (base: string, pages: readonly { readonly dir: string; readonly doc: PageDoc; readonly prose: string }[]) =>
    pages.map((page): [string, string] => {
        const [heading, ...rest] = page.prose.split(`\n\n`);
        const keyFiles = page.doc.keyFiles.map((anchor) => {
            const relative = anchor.path.startsWith(`${page.dir}/`) ? anchor.path.slice(page.dir.length + 1) : anchor.path;
            const target = anchor.line === undefined ? relative : `${relative}#L${anchor.line}`;
            return `- [${relative}](${target}): ${anchor.what}`;
        });
        return [`${base}/${page.dir}/README.md`, [heading, page.doc.oneLiner, ...rest, `## Key files`, `${keyFiles.join(`\n`)}\n`].join(`\n\n`)];
    });

export const documentationFiles = (now: number): [string, string][] => {
    // Published two days ago; the draft is twenty minutes old, before the visitor arrives.
    const published = now - 2 * 86_400_000;
    const drafted = now - 20 * 60_000;
    return [
        [`web/${ARCHITECTURE}/repo.json`, WEB_REPO_DOC(published)],
        [`web/${ARCHITECTURE}/index.json`, WEB_INDEX(published)],
        ...WEB_GUIDES.map(({ id, title, oneLiner, body }): [string, string] => [`web/${GUIDE}/${id}.md`, `# ${title}\n\n${oneLiner}\n\n${body}\n`]),
        // Published package pages sit on the package itself, not under the docs directory.
        ...pageFiles(`web`, WEB_PAGES),

        [`${STAGING}/api/repo.json`, API_REPO_DOC(drafted)],
        [`${STAGING}/api/index.json`, API_INDEX(drafted)],
        // Staged package pages mirror under the staging root instead.
        ...pageFiles(`${STAGING}/api`, API_PAGES),
    ];
};
