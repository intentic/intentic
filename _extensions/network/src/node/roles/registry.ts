import { type CatalogPage, GuideSearchAnswerSchema } from "@intentic/network-protocol";
import { holderOfUrl, readDoor, resolveLocator } from "../authors.js";
import { checkPageAt, type Finder } from "../client/holders.js";
import { readAuthor } from "../client/read-author.js";
import type { FollowStore } from "../follow/follow-store.js";
import type { PeerNet } from "../../peers/net.js";
import type { NodeStore } from "../node-store.js";
import type { Labels } from "./labels.js";
import { authorsNamed, doorUrlsOf, type RoleSettings } from "./role-settings.js";
import type { RoleStore, ScopeWhy } from "./role-store.js";
import { wordsOf } from "../../values.js";

/* THE REGISTRY: it keeps the authors in its scope, read from wherever they are held, verified, and serves and indexes
   them like everything else it holds. With `roleRegistry` on, the scope is:
   - every intentic-network/4 author this sandbox follows;
   - the authors `registryAuthors` names (an author id as it is; a host or domain resolved to the author whose node it is);
   - the authors this sandbox shelters (what they push is their sync);
   - the authors the guides (the `guides` setting, and this sandbox's own guide) list with a type `registryTypes` names or a
     language `registryLanguages` names, each page checked against its own registry first, at most 50 per word.
   An author the owner refused is out of scope. Each pass (the poll, and every 15 minutes) syncs the scoped authors not
   synced for longest, up to 32: one read as a follower reads (client/read-author.ts), its own nodes, its shelters and the
   registries the guides name, ranked by coverage after spot checks, each filling the gaps the ones before left; every
   envelope verified against the key set before it is kept. What each read found, from where, and what fell short is kept
   (node4_scope) for the Roles tab. The catalog then lists them with their heads and gaps, its types and languages, and
   the holders it read from as `peers`. Not built yet: holding the stream door open to each holder for what arrives
   between passes; a pass catches up instead. */

const SYNC_PER_PASS = 32;
const SYNC_GAP_MS = 15 * 60_000;
const AUTHORS_PER_WORD = 50;
const RESOLVE_DEADLINE_MS = 20_000;
const PEERS_KEPT = 32;

export interface RegistryDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly follows: FollowStore;
    readonly settings: () => Promise<RoleSettings>;
    readonly net: Pick<PeerNet, `get` | `resolve`>;
    readonly finder: Finder;
    readonly labels: Labels;
    // The authors the shelter admits now.
    readonly sheltered: () => Promise<readonly string[]>;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

type Entry = { readonly author: string; readonly why: ScopeWhy };

type Word = { readonly type?: string; readonly lang?: string };

// The authors a checked page lists with that type or language (an entry without its own falls back to the page's).
const authorsWith = (page: CatalogPage, word: Word): string[] =>
    page.authors
        .filter((entry) => (word.type === undefined || (entry.types ?? page.types ?? []).includes(word.type)) && (word.lang === undefined || (entry.languages ?? page.languages ?? []).includes(word.lang)))
        .map((entry) => entry.author);

// The authors the guides list with one type or language, from pages checked against their own registries.
const listedBy = async (deps: RegistryDeps, guides: readonly string[], word: Word, signal: AbortSignal): Promise<string[]> => {
    const authors = new Set<string>();
    for (const url of guides) {
        const guide = holderOfUrl(url);
        const answer = guide === undefined ? undefined : await readDoor(deps.net, guide, `guide/search`, { ...word, limit: 20 }, GuideSearchAnswerSchema, signal);
        for (const page of answer?.ok === true ? answer.value.pages : []) {
            const checked = await checkPageAt(deps, page, signal);
            for (const author of checked.ok ? authorsWith(checked.value, word) : []) {
                authors.add(author);
            }
        }
        if (authors.size >= AUTHORS_PER_WORD) {
            break;
        }
    }
    return [...authors].slice(0, AUTHORS_PER_WORD);
};

// Who is in scope now, each once with the first reason found.
const scopeOf = async (deps: RegistryDeps, settings: RoleSettings, signal: AbortSignal): Promise<Entry[]> => {
    const entries: Entry[] = deps.follows.all().map((followed) => ({ author: followed.author, why: `follows` }));
    const named = authorsNamed(settings.registryAuthors);
    entries.push(...named.ids.map((author): Entry => ({ author, why: `named` })));
    for (const locator of named.locators) {
        const located = await resolveLocator({ store: deps.node, net: deps.net, now: deps.now }, locator, AbortSignal.any([signal, AbortSignal.timeout(RESOLVE_DEADLINE_MS)])).catch((error: Error) => ({ ok: false as const, reason: error.message }));
        if (located.ok) {
            entries.push({ author: located.value.author, why: `named` });
        } else {
            deps.log(`intentic-network/4: the registry could not find ${locator}: ${located.reason}`);
        }
    }
    entries.push(...(await deps.sheltered()).map((author): Entry => ({ author, why: `sheltered` })));
    const guides = doorUrlsOf(settings.guides);
    for (const type of wordsOf(settings.registryTypes)) {
        entries.push(...(await listedBy(deps, guides, { type }, signal)).map((author): Entry => ({ author, why: `type` })));
    }
    for (const lang of wordsOf(settings.registryLanguages)) {
        entries.push(...(await listedBy(deps, guides, { lang }, signal)).map((author): Entry => ({ author, why: `language` })));
    }
    const refused = new Set((await deps.labels.refusals()).flatMap((refusal) => refusal.author ?? []));
    const seen = new Set<string>();
    return entries.filter((entry) => !refused.has(entry.author) && !seen.has(entry.author) && seen.add(entry.author) !== undefined);
};

export const createRegistry = (deps: RegistryDeps) => {
    let running: Promise<void> | undefined;

    const syncOne = async (entry: Entry, signal: AbortSignal): Promise<void> => {
        if (entry.why === `sheltered`) {
            // What a sheltered author pushes is its sync: verified as it came in.
            deps.roles.synced(entry.author, deps.now(), [], null);
            return;
        }
        const read = await readAuthor({ ...deps, finder: deps.finder }, entry.author, [], signal).catch((error: Error) => error);
        if (read instanceof Error) {
            deps.roles.synced(entry.author, deps.now(), [], read.message.slice(0, 500));
            return;
        }
        const problems = [...read.problems, ...read.read.problems].join(`; `).slice(0, 1000);
        deps.roles.synced(entry.author, deps.now(), read.holders, problems === `` ? null : problems);
    };

    const pass = async (signal: AbortSignal): Promise<void> => {
        const settings = await deps.settings();
        if (!settings.roleRegistry) {
            deps.roles.setScope([]);
            return;
        }
        deps.roles.setScope(await scopeOf(deps, settings, signal));
        const due = deps.roles
            .scoped()
            .filter((each) => each.syncedAt === null || deps.now() - each.syncedAt >= SYNC_GAP_MS || each.problem !== null)
            .toSorted((a, b) => (a.syncedAt ?? 0) - (b.syncedAt ?? 0))
            .slice(0, SYNC_PER_PASS);
        for (const scoped of due) {
            await syncOne(scoped, signal);
        }
    };

    return {
        // One pass: the scope worked out again and the authors due synced. Passes do not overlap.
        sync: (signal: AbortSignal): Promise<void> => {
            running ??= pass(signal).finally(() => {
                running = undefined;
            });
            return running;
        },
        // The holders its reads used most recently, for its catalog's `peers`.
        peers: (): string[] => [...new Set(deps.roles.scoped().flatMap((each) => each.holders.filter((holder) => holder.used && holder.role !== `own`).map((holder) => holder.url)))].slice(0, PEERS_KEPT),
    };
};
