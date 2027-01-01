import type { DemoFinding } from "./problems.posthog";

// The services acme-shop runs, as Problems reads them: the checks its web repository declares, and one connected problem
// feed.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const told = (source: `check` | `feed`, connection: string, id: string, rest: Pick<DemoFinding, `title` | `summary` | `since`> & Partial<DemoFinding>): DemoFinding => ({
    id,
    connection,
    source,
    sourceId: id,
    kind: source,
    lane: `fix`,
    severity: `warning`,
    code: [],
    untrusted: { detail: rest.summary },
    hidden: false,
    actions: [`fix`, `hide`],
    ...rest,
});

/** What is wrong with what acme-shop runs. */
export const watchedFindings = (now: number): DemoFinding[] => [
    told(`check`, `Checkout`, `ops-checkout`, {
        severity: `critical`,
        title: `Checkout`,
        summary: `Answered HTTP 502`,
        link: `https://shop.acme.example/health`,
        since: now - 12 * MINUTE,
    }),
    told(`feed`, `warehouse`, `ops-disk`, {
        title: `Disk nearly full on db-2`,
        short: { subject: `db-2 disk`, detail: `412 of 450 GB used` },
        summary: `412 GB of 450 GB used. It grows by about 6 GB a day.`,
        since: now - 5 * HOUR,
        agent: { conversationId: `ops-disk`, attempt: 1, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, ownerStep: `Delete the snapshots from before November on db-2, or give the volume 200 GB more.`, why: `Nightly snapshots are kept permanently since the October migration, and they now take 290 GB of the volume.` },
    }),
    told(`check`, `Nightly backup`, `ops-backup`, {
        title: `Nightly backup`,
        summary: `finishedAt is 2026-12-26T02:14:00.000Z, too long ago`,
        link: `https://backup.acme.example/last.json`,
        since: now - 26 * HOUR,
        agent: { conversationId: `ops-backup`, attempt: 1, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` },
    }),
    // Its fix has just landed: it clears by itself.
    told(`feed`, `warehouse`, `ops-leftovers`, {
        title: `Old exports are not being deleted`,
        short: { subject: `Old exports`, detail: `1,204 past their 30 days` },
        summary: `1,204 exports are past their 30 days.`,
        since: now - 9 * HOUR,
        agent: { conversationId: `ops-leftovers`, attempt: 1, stance: `landed`, label: `Fix landed`, said: `landed`, hint: ``, landedAt: now - 2 * HOUR },
    }),
    // It went wrong last week too, and nobody has been on it this time.
    told(`check`, `Website build`, `ops-website`, {
        title: `Website build`,
        summary: `buildId is 2026-12-29T20:31:04.368Z, older than the commit of 2026-12-29T22:38:24.000Z`,
        link: `https://acme.example/build.json`,
        since: now - 8 * HOUR,
        before: { conversationId: `ops-website-before`, step: `Press Run on site-publish in Apps, or Run workflow on https://github.com/acme/web/actions/workflows/site-publish.yml.`, why: `The host stopped building the website because the account's monthly build minutes ran out on December 27.`, at: now - 26 * HOUR },
    }),
    // Its agent found it already fixed: nothing is left but for the feed to see it.
    told(`feed`, `warehouse`, `ops-certificate`, {
        title: `Certificate expires in 3 days`,
        short: { subject: `Certificate`, detail: `expires in 3 days` },
        summary: `warehouse.acme.example, renewed by certbot.`,
        since: now - 7 * HOUR,
        agent: { conversationId: `ops-certificate`, attempt: 1, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, clears: { at: now - 4 * HOUR, by: now + 20 * HOUR }, why: `The renewal went through at 06:10. The warehouse reads certificates once a day, at noon.` },
    }),
    // Its agent came back with nothing.
    told(`check`, `Orders API`, `ops-latency`, {
        title: `Orders API`,
        summary: `p95 is 2140, over 800`,
        since: now - 30 * HOUR,
        agent: { conversationId: `ops-latency`, attempt: 1, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, why: `I could not reproduce it: the slow requests all come between 02:00 and 03:00, and the log for that hour is already rotated away.` },
    }),
    // Its fix landed two days ago, and the check still fails.
    told(`check`, `Search index`, `ops-search`, {
        title: `Search index`,
        summary: `indexedAt is 2026-12-24T04:00:00.000Z, too long ago`,
        since: now - 80 * HOUR,
        agent: { conversationId: `ops-search`, attempt: 1, stance: `landed`, label: `Fix landed`, said: `landed`, hint: ``, landedAt: now - 50 * HOUR },
    }),
];

const watch = (kind: string, name: string, url: string, state: string, repo?: string) => ({ key: `${kind}:${name}`, kind, name, url, state, repo, readAt: Date.now() - MINUTE });
/** Everything it watches, wrong or not. */
export const demoWatches = () => [
    watch(`feed`, `warehouse`, `https://warehouse.acme.example/problems`, `ok`),
    watch(`check`, `Checkout`, `https://shop.acme.example/health`, `problem`, `web`),
    watch(`check`, `Nightly backup`, `https://backup.acme.example/last.json`, `problem`, `web`),
    watch(`check`, `Search`, `https://search.acme.example/status`, `failing`, `web`),
    watch(`check`, `Storefront`, `https://shop.acme.example`, `ok`, `web`),
];
