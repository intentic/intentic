import type { RawContext } from "@intentic/contract-serve";
import { json } from "../../transport";
import { putCard, workCard } from "../board/workCards";

// The operations extension's backend namespace (its src/server/routes.ts): what is wrong with the services acme-shop runs,
// and everything it watches. A press answers as the backend would: Investigate puts a card on the board, hiding takes the
// problem out of sight.
const OPERATIONS = `/x/intentic.operations`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface DemoProblem {
    readonly id: string;
    readonly where: string;
    readonly from: `check` | `feed`;
    readonly severity: `danger` | `warning`;
    readonly title: string;
    readonly detail: string;
    readonly url?: string;
    readonly since: number;
    readonly hidden: boolean;
    readonly agent?: {
        readonly conversationId: string;
        readonly stance: string;
        readonly label: string;
        readonly said?: string;
        readonly hint: string;
        readonly ownerStep?: string;
        readonly clears?: { readonly at: number; readonly by: number };
        readonly why?: string;
        readonly landedAt?: number;
    };
    readonly before?: { readonly conversationId: string; readonly step: string; readonly why?: string; readonly at: number };
}

const seed = (now: number): DemoProblem[] => [
    {
        id: `ops-checkout`,
        where: `Checkout`,
        from: `check`,
        severity: `danger`,
        title: `Checkout`,
        detail: `Answered HTTP 502`,
        url: `https://shop.acme.example/health`,
        since: now - 12 * MINUTE,
        hidden: false,
    },
    {
        id: `ops-disk`,
        where: `warehouse`,
        from: `feed`,
        severity: `warning`,
        title: `Disk nearly full on db-2`,
        detail: `412 GB of 450 GB used. It grows by about 6 GB a day.`,
        since: now - 5 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-disk`, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, ownerStep: `Delete the snapshots from before November on db-2, or give the volume 200 GB more.`, why: `Nightly snapshots are kept for good since the October migration, and they now take 290 GB of the volume.` },
    },
    {
        id: `ops-backup`,
        where: `Nightly backup`,
        from: `check`,
        severity: `warning`,
        title: `Nightly backup`,
        detail: `finishedAt is 2026-12-26T02:14:00.000Z, too long ago`,
        url: `https://backup.acme.example/last.json`,
        since: now - 26 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-backup`, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` },
    },
    // Its fix has just landed: it clears by itself.
    {
        id: `ops-leftovers`,
        where: `warehouse`,
        from: `feed`,
        severity: `warning`,
        title: `Old exports are not being deleted`,
        detail: `1,204 exports are past their 30 days.`,
        since: now - 9 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-leftovers`, stance: `landed`, label: `Fix landed`, said: `landed`, hint: ``, landedAt: now - 2 * HOUR },
    },
    // It went wrong last week too, and nobody has been on it this time.
    {
        id: `ops-website`,
        where: `Website build`,
        from: `check`,
        severity: `warning`,
        title: `Website build`,
        detail: `buildId is 2026-12-29T20:31:04.368Z, older than the commit of 2026-12-29T22:38:24.000Z`,
        url: `https://acme.example/build.json`,
        since: now - 8 * HOUR,
        hidden: false,
        before: { conversationId: `ops-website-before`, step: `Press Run on site-publish in Apps, or Run workflow on https://github.com/acme/web/actions/workflows/site-publish.yml.`, why: `The host stopped building the website because the account's monthly build minutes ran out on December 27.`, at: now - 26 * HOUR },
    },
    // Its agent found it already fixed: nothing is left but for the feed to see it.
    {
        id: `ops-certificate`,
        where: `warehouse`,
        from: `feed`,
        severity: `warning`,
        title: `Certificate expires in 3 days`,
        detail: `warehouse.acme.example, renewed by certbot.`,
        since: now - 7 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-certificate`, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, clears: { at: now - 4 * HOUR, by: now + 20 * HOUR }, why: `The renewal went through at 06:10. The warehouse reads certificates once a day, at noon.` },
    },
    // Its agent came back with nothing.
    {
        id: `ops-latency`,
        where: `Orders API`,
        from: `check`,
        severity: `warning`,
        title: `Orders API`,
        detail: `p95 is 2140, over 800`,
        since: now - 30 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-latency`, stance: `ended`, label: `Nothing changed`, said: `unchanged`, hint: ``, why: `I could not reproduce it: the slow requests all come between 02:00 and 03:00, and the log for that hour is already rotated away.` },
    },
    // Its fix landed two days ago, and the check still fails.
    {
        id: `ops-search`,
        where: `Search index`,
        from: `check`,
        severity: `warning`,
        title: `Search index`,
        detail: `indexedAt is 2026-12-24T04:00:00.000Z, too long ago`,
        since: now - 80 * HOUR,
        hidden: false,
        agent: { conversationId: `ops-search`, stance: `landed`, label: `Fix landed`, said: `landed`, hint: ``, landedAt: now - 50 * HOUR },
    },
];

const watch = (kind: string, name: string, url: string, state: string, repo?: string) => ({ key: `${kind}:${name}`, kind, name, url, state, repo, readAt: Date.now() - MINUTE });
const watches = () => [
    watch(`feed`, `warehouse`, `https://warehouse.acme.example/problems`, `ok`),
    watch(`check`, `Checkout`, `https://shop.acme.example/health`, `problem`, `web`),
    watch(`check`, `Nightly backup`, `https://backup.acme.example/last.json`, `problem`, `web`),
    watch(`check`, `Search`, `https://search.acme.example/status`, `failing`, `web`),
    watch(`check`, `Storefront`, `https://shop.acme.example`, `ok`, `web`),
];

let problems: DemoProblem[] | undefined;
const current = (): DemoProblem[] => {
    problems ??= seed(Date.now());
    return problems;
};
const snapshot = () => ({ problems: current(), watches: watches() });

const press = (id: string, verb: string): Response => {
    const target = current().find((each) => each.id === id);
    if (target === undefined) {
        return json({ error: `that problem is no longer open` }, 404);
    }
    const change = (patch: Partial<DemoProblem>): void => {
        problems = current().map((each) => (each.id === id ? { ...each, ...patch } : each));
    };
    if (verb !== `fix`) {
        change({ hidden: verb === `hide` });
        return json({ ok: true });
    }
    putCard(workCard({ id, title: target.title, now: Date.now(), startIn: `web`, todo: `Read what the check saw` }));
    change({ agent: { conversationId: id, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` } });
    return json({ conversationId: id });
};

const presses = Object.fromEntries(seed(0).flatMap(({ id }) => [`fix`, `hide`, `show`].map((verb) => [`POST ${OPERATIONS}/problems/${id}/${verb}`, () => press(id, verb)] as const)));

export const operationsBackend = {
    [`GET ${OPERATIONS}/snapshot`]: () => json(snapshot()),
    [`POST ${OPERATIONS}/refresh`]: () => json(snapshot()),
    ...presses,
} satisfies Readonly<Record<string, (context: RawContext) => Response>>;
