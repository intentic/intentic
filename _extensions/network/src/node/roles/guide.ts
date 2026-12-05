import {
    AnnounceBodySchema,
    announceSubject,
    CatalogAnswerSchema,
    catalogHeads,
    checkCatalogPage,
    checkPow,
    fail,
    coverageOf,
    GUIDE_PAGE_MAX,
    GuideSearchQuerySchema,
    type Json,
    KeysAnswerSchema,
    mergeHeads,
    pass,
    type SignedCatalogPage,
    sizeOf,
    type Verdict,
} from "@intentic/network-protocol";
import { z } from "zod";
import { type Holder, holderOfUrl, readDoor } from "../authors.js";
import { heldKeyLog } from "../key-logs.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import type { SelfAuthor } from "../self.js";
import { suiteVerify } from "../suite-verify.js";
import { doorUrlsOf, type RoleSettings } from "./role-settings.js";
import type { GuidePage, HeardVia, RoleStore } from "./role-store.js";
import type { DoorAnswer } from "./shelter.js";

/* THE GUIDE: it reads holders' signed catalogs and answers "who holds this?" with those signed pages. With `roleGuide` on:
   - it hears of holders three ways, so no single list is where discovery starts: its own seed list (`guideSeeds`), an
     announcement (`POST guide/announce`, which carries no trust, only the proof of work its catalog asks for), and the
     `peers` every catalog page it read names (gossip);
   - each pass (the poll, and every 30 minutes a holder) it reads a holder's catalog from the holder itself, page by page
     (up to 8), checks every page against the holder's own key log read there, and keeps the pages that check out and
     whose `url` is where it read them; a holder that fails keeps its last good pages and the problem is shown;
   - `GET guide/search` answers by author, type, language or words with the pages kept, best coverage first: for an author,
     each page's coverage of that author against what all the pages together claim; otherwise how many counts of the
     matching authors a page claims. A reader trusts none of it: it checks each page against its own registry and
     spot-checks the counts (client/holders.ts).
   Its own catalog says `guide`, names its best holders as `peers`, and the work `guide/announce` asks. */

const CRAWL_PER_PASS = 16;
const CRAWL_GAP_MS = 30 * 60_000;
const PAGES_PER_HOLDER = 8;
const HOLDERS_MAX = 1000;
const SEARCHED_PAGES = 500;
const ANNOUNCE_BITS = 16;
const ANNOUNCE_DEADLINE_MS = 20_000;
const PEERS_NAMED = 32;

export interface GuideDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly self: SelfAuthor;
    readonly settings: () => Promise<Pick<RoleSettings, `roleGuide` | `guideSeeds`>>;
    readonly net: Pick<NodeNet, `get`>;
    readonly now: () => number;
    readonly log: (message: string) => void;
    // The proof of work `guide/announce` asks, in zero bits; ANNOUNCE_BITS when left out.
    readonly announceBits?: number | undefined;
}

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const refusal = (status: number, error: string, pow?: number): DoorAnswer => ({ status, body: asJson(pow === undefined ? { error } : { error, pow }) });

type Read = { readonly holder: string; readonly roles: SignedCatalogPage[`catalog`][`roles`]; readonly pages: { readonly offset: number; readonly page: SignedCatalogPage }[] } | { readonly problem: string };

type Fetched = { readonly offset: number; readonly page: SignedCatalogPage };

// The pages of one holder's catalog as it serves them, up to PAGES_PER_HOLDER; a page that cannot be read ends the list.
const fetchPages = async (deps: GuideDeps, holder: Holder, signal: AbortSignal): Promise<Verdict<Fetched[]>> => {
    const pages: Fetched[] = [];
    let cursor: string | undefined;
    for (let offset = 0; offset < PAGES_PER_HOLDER; offset++) {
        const answer = await readDoor(deps.net, holder, `catalog`, { cursor }, CatalogAnswerSchema, signal);
        if (!answer.ok) {
            return pages.length === 0 ? fail(answer.reason) : pass(pages);
        }
        pages.push({ offset, page: answer.value.page });
        cursor = answer.value.page.catalog.next;
        if (cursor === undefined) {
            break;
        }
    }
    return pass(pages);
};

// Why the pages do not stand for the holder at `url`, checked against the key log it serves for itself; undefined when
// they do.
const pagesProblem = async (deps: GuideDeps, holder: Holder, author: string, pages: readonly Fetched[], signal: AbortSignal): Promise<string | undefined> => {
    const keys = await readDoor(deps.net, holder, `keys`, { author }, KeysAnswerSchema, signal);
    if (!keys.ok) {
        return `its key log could not be read there: ${keys.reason}`;
    }
    const log = heldKeyLog(deps.node, author, keys.value.statements);
    if (!log.ok) {
        return `its key log does not verify: ${log.reason}`;
    }
    for (const { page } of pages) {
        const checked = checkCatalogPage(page, log.value.state, suiteVerify);
        if (!checked.ok) {
            return `a catalog page does not verify: ${checked.reason}`;
        }
        if (page.catalog.holder !== author || page.catalog.url !== holder.url) {
            return `a page names another holder or another address than ${holder.url}`;
        }
    }
    return undefined;
};

// One holder's catalog read from the holder, every page checked against the key log it serves for itself.
const readCatalog = async (deps: GuideDeps, url: string, signal: AbortSignal): Promise<Read> => {
    const holder = holderOfUrl(url);
    if (holder === undefined) {
        return { problem: `${url} is no https address for doors` };
    }
    const fetched = await fetchPages(deps, holder, signal);
    if (!fetched.ok) {
        return { problem: fetched.reason };
    }
    const first = fetched.value[0]?.page.catalog;
    if (first === undefined) {
        return { problem: `${url} serves no catalog` };
    }
    const problem = await pagesProblem(deps, holder, first.holder, fetched.value, signal);
    return problem === undefined ? { holder: first.holder, roles: first.roles, pages: fetched.value } : { problem };
};

// The pages that answer a search, best first.
const ranked = (pages: readonly GuidePage[], author: string | undefined, matches: (entry: SignedCatalogPage[`catalog`][`authors`][number]) => boolean): SignedCatalogPage[] => {
    if (author !== undefined) {
        const known = mergeHeads(...pages.map((each) => catalogHeads(each.page.catalog)));
        return pages
            .map((each) => ({ page: each.page, score: coverageOf(catalogHeads(each.page.catalog), known, [author]).held }))
            .toSorted((a, b) => b.score - a.score)
            .map((each) => each.page);
    }
    return pages
        .map((each) => ({ page: each.page, score: each.page.catalog.authors.filter(matches).reduce((sum, entry) => sum + entry.keys.reduce((held, head) => held + sizeOf(head.held), 0), 0) }))
        .toSorted((a, b) => b.score - a.score)
        .map((each) => each.page);
};

export const createGuide = (deps: GuideDeps) => {
    const announceBits = deps.announceBits ?? ANNOUNCE_BITS;

    const crawlOne = async (url: string, signal: AbortSignal): Promise<void> => {
        const read = await readCatalog(deps, url, signal).catch((error: Error) => ({ problem: error.message }));
        deps.roles.fetched(url, deps.now(), `problem` in read ? { problem: read.problem.slice(0, 500) } : read);
        if (`problem` in read) {
            return;
        }
        for (const peer of read.pages.flatMap((each) => each.page.catalog.peers ?? [])) {
            if (deps.roles.guideCounts().holders < HOLDERS_MAX) {
                deps.roles.heard(peer, `gossip`, deps.now());
            }
        }
    };

    const hear = (urls: readonly string[], via: HeardVia): void => {
        for (const url of urls) {
            deps.roles.heard(url, via, deps.now());
        }
    };

    return {
        announceBits,
        // One pass: the seeds heard, and the holders not read for longest read again.
        crawl: async (signal: AbortSignal): Promise<void> => {
            const settings = await deps.settings();
            if (!settings.roleGuide) {
                return;
            }
            hear(doorUrlsOf(settings.guideSeeds), `seed`);
            const due = deps.roles
                .guideHolders()
                .filter((each) => each.fetchedAt === null || deps.now() - each.fetchedAt >= CRAWL_GAP_MS)
                .slice(0, CRAWL_PER_PASS);
            for (const holder of due) {
                await crawlOne(holder.url, signal);
            }
        },
        // GET guide/search: the kept pages that answer, best coverage first, paged by offset.
        search: async (request: Request): Promise<DoorAnswer> => {
            if (!(await deps.settings()).roleGuide) {
                return refusal(404, `this sandbox is not a guide`);
            }
            const params = Object.fromEntries([...new URL(request.url).searchParams].filter(([, value]) => value !== ``));
            const query = GuideSearchQuerySchema.safeParse(params);
            if (!query.success) {
                return refusal(400, query.error.issues[0]?.message ?? `not a guide search`);
            }
            const { author, type, lang, q, cursor, limit } = query.data;
            const words = q?.toLowerCase();
            const matches = (entry: SignedCatalogPage[`catalog`][`authors`][number]): boolean =>
                (author === undefined || entry.author === author) && (type === undefined || (entry.types ?? []).includes(type)) && (words === undefined || entry.author.startsWith(words) || (entry.types ?? []).some((each) => each.toLowerCase().includes(words)));
            const found = deps.roles.pagesFor({ author, type, lang }, SEARCHED_PAGES).filter((each) => each.page.catalog.authors.some(matches));
            const offset = Number(cursor ?? `0`);
            const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
            const capped = Math.min(limit, GUIDE_PAGE_MAX);
            const pages = ranked(found, author, matches).slice(start, start + capped);
            return { status: 200, body: asJson(start + capped < found.length ? { pages, cursor: String(start + capped) } : { pages }) };
        },
        // POST guide/announce: a holder heard of for the work it paid, its catalog read now.
        announce: async (raw: Json): Promise<DoorAnswer> => {
            if (!(await deps.settings()).roleGuide) {
                return refusal(404, `this sandbox is not a guide`);
            }
            const body = AnnounceBodySchema.safeParse(raw);
            if (!body.success) {
                return refusal(400, `an announcement is { url, pow }: ${body.error.issues[0]?.message ?? `malformed`}`);
            }
            const self = await deps.self.ensure();
            if (!checkPow(announceSubject({ holder: self.author, url: body.data.url }), body.data.pow, announceBits)) {
                return refusal(403, `the work does not reach ${announceBits} bits over { door: "announce", holder: ${self.author}, url }`, announceBits);
            }
            // Past the most it keeps, as for gossip: a holder it knows is read again, a new one refused.
            if (deps.roles.guideCounts().holders >= HOLDERS_MAX && !deps.roles.guideKnows(body.data.url)) {
                return refusal(503, `this guide keeps no more than ${HOLDERS_MAX} holders and knows as many`);
            }
            hear([body.data.url], `announce`);
            await crawlOne(body.data.url, AbortSignal.timeout(ANNOUNCE_DEADLINE_MS));
            return { status: 200, body: { ok: true } };
        },
        // The holders whose catalogs checked out, the most pages first, for its own catalog's `peers`.
        peers: (): string[] =>
            deps.roles
                .guideHolders()
                .filter((each) => each.holder !== null && each.problem === null)
                .map((each) => each.url)
                .slice(0, PEERS_NAMED),
    };
};
