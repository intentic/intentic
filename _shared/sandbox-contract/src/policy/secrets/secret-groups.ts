import type { CapabilityKind } from "../../schemas/capabilities.js";
import type { SecretGroup, SecretGroupReason, SecretInventoryEntry } from "../../schemas/secrets.js";
import { CAPABILITY_KIND_TRAITS } from "../capabilities/capability-kinds.js";

// WHAT EACH SECRET IS FOR (2026-12-16): the group the Secrets page lists an inventory entry under, worked out from what the
// sandbox already knows rather than from names alone. Most secrets are named by agents mid-conversation, so a first word
// is a poor guide: three tokens for one API start with three different words, and a name shared by nothing makes a group
// of one. Each entry takes the first answer that holds, strongest first:
//
//   1. a group a person picked, then one an agent named when it stored the secret;
//   2. the managed stack it is granted to (schemas/stack-grants.ts);
//   3. a computer: kept in a computer's keyring, a machine or network connection, or named after a paired computer;
//   4. a signed-in account (an identity, a browser profile);
//   5. the service its hosts are at, when another entry goes there too;
//   6. a name prefix: up to a `__`, shared with another name, or a first word shared by three;
//   7. what is left: a connection, or anything else.
//
// Pure, over the whole inventory at once, since 5 and 6 count. The daemon joins the result onto its inventory; the demo
// daemon runs the same function, so the two cannot group differently.

/** A group a person or an agent named for one entry, by its inventory key. */
export interface SecretGroupPick {
    readonly name: string;
    readonly by: `owner` | `agent`;
}

/** What the sandbox knows beyond the entries themselves. Each part may be missing: an unreadable part costs its rule only. */
export interface SecretGroupFacts {
    readonly picks?: ReadonlyMap<string, SecretGroupPick> | undefined;
    /** Each managed stack's grant: the names it may receive. */
    readonly stacks?: readonly { readonly stack: string; readonly secrets: readonly string[] }[] | undefined;
    /** The paired computers, by their device cards' ids. */
    readonly computers?: readonly string[] | undefined;
    /** A connection's kind, by its capability id. */
    readonly kinds?: ReadonlyMap<string, CapabilityKind> | undefined;
}

type Entry = Pick<SecretInventoryEntry, `key` | `kind` | `hosts` | `lastUse`>;

// A service is two entries going to the same place; a first word, three names sharing it (two is a coincidence).
const SERVICE_MIN = 2;
const NAMESPACE_MIN = 2;
const FIRST_WORD_MIN = 3;

const named = (by: SecretGroupReason, name: string): SecretGroup => ({ key: `#${name.toLowerCase()}`, by, name });
const builtIn = (by: SecretGroupReason): SecretGroup => ({ key: `@${by}`, by });

// Second-level labels under a country code that are a public suffix of their own (`example.co.uk`).
const COUNTRY_SECOND_LEVEL = new Set([`co`, `com`, `net`, `org`, `gov`, `edu`, `ac`]);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
// A host a ledger detail or a list names: letters, digits, dots and dashes, with a dot somewhere.
const HOST_LIKE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;

/** The domain a host is registered under (`api.github.com` → `github.com`), an address as itself. */
export const registrableDomain = (host: string): string | undefined => {
    const bare = host.trim().toLowerCase().replace(/^\*\./u, ``).replace(/\.$/u, ``);
    if (IPV4.test(bare)) {
        return bare;
    }
    if (!HOST_LIKE.test(bare)) {
        return undefined;
    }
    const labels = bare.split(`.`);
    const last = labels.at(-1) ?? ``;
    const second = labels.at(-2) ?? ``;
    const take = labels.length > 2 && last.length === 2 && COUNTRY_SECOND_LEVEL.has(second) ? 3 : 2;
    return labels.slice(-take).join(`.`);
};

// The one domain most of an entry's hosts are at: its host guard's list, else where it was last sent (a request the
// gateway carried, a page it was typed into). Ties go to the list's first.
const serviceOf = (entry: Entry): string | undefined => {
    const hosts = entry.hosts?.list ?? [];
    const sent = entry.lastUse !== undefined && (entry.lastUse.lane === `gateway` || entry.lastUse.lane === `browser`) ? entry.lastUse.detail : undefined;
    const candidates = hosts.length > 0 ? hosts : sent === undefined ? [] : [sent];
    const counts = new Map<string, number>();
    for (const host of candidates) {
        const domain = registrableDomain(host);
        if (domain !== undefined) {
            counts.set(domain, (counts.get(domain) ?? 0) + 1);
        }
    }
    let best: string | undefined;
    for (const [domain, count] of counts) {
        if (best === undefined || count > (counts.get(best) ?? 0)) {
            best = domain;
        }
    }
    return best;
};

// A computer's id as a run of a name's words: `radarsu-server` is `RADARSU_SERVER_…`.
const asWords = (text: string): string => `_${text.toLowerCase().replace(/[^a-z0-9]+/gu, `_`)}_`;

const namedAfterComputer = (key: string, computers: readonly string[]): boolean => {
    const words = asWords(key);
    return computers.some((computer) => asWords(computer) !== `__` && words.includes(asWords(computer)));
};

const kindGroup = (kind: CapabilityKind | undefined): `computers` | `accounts` | undefined => {
    if (kind === undefined) {
        return undefined;
    }
    const group = CAPABILITY_KIND_TRAITS[kind].group;
    if (group === `machines` || group === `network`) {
        return `computers`;
    }
    return group === `accounts` ? `accounts` : undefined;
};

// What rules 1 to 4 answer for one entry on its own, or undefined for an entry the counting rules decide.
const ownGroup = (entry: Entry, facts: SecretGroupFacts, stackOf: ReadonlyMap<string, string>): SecretGroup | undefined => {
    const pick = facts.picks?.get(entry.key);
    if (pick !== undefined) {
        return named(pick.by, pick.name);
    }
    if (entry.kind === `provider`) {
        return builtIn(`connections`);
    }
    const stack = entry.kind === `capability` ? undefined : stackOf.get(entry.key);
    if (stack !== undefined) {
        return named(`stack`, stack);
    }
    if (entry.kind === `device`) {
        return builtIn(`computers`);
    }
    if (entry.kind === `capability`) {
        const byKind = kindGroup(facts.kinds?.get(entry.key));
        return byKind === undefined ? undefined : builtIn(byKind);
    }
    return namedAfterComputer(entry.key, facts.computers ?? []) ? builtIn(`computers`) : undefined;
};

// The prefix a name shares by its own spelling: up to its first `__`, else its first word.
const namespaceOf = (key: string): string | undefined => {
    const at = key.indexOf(`__`);
    return at > 0 ? key.slice(0, at) : undefined;
};
const firstWordOf = (key: string): string | undefined => {
    const at = key.indexOf(`_`);
    return at > 1 ? key.slice(0, at) : undefined;
};

const countBy = <T>(items: readonly T[], keyOf: (item: T) => string | undefined): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const item of items) {
        const key = keyOf(item)?.toLowerCase();
        if (key !== undefined) {
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    }
    return counts;
};

// Which stack each granted name goes under. A name granted to two stacks goes under the first by name, so a page load
// cannot flip it.
const stacksByName = (stacks: SecretGroupFacts["stacks"]): Map<string, string> => {
    const stackOf = new Map<string, string>();
    for (const grant of [...(stacks ?? [])].toSorted((left, right) => left.stack.localeCompare(right.stack))) {
        for (const name of grant.secrets) {
            if (!stackOf.has(name)) {
                stackOf.set(name, grant.stack);
            }
        }
    }
    return stackOf;
};

// 5: the same service as another entry, whatever kind each is (a connection and a token for one API). Files those into
// `groups` and answers the entries still unplaced.
const byService = (rest: readonly Entry[], groups: Map<string, SecretGroup>): Entry[] => {
    const services = new Map(rest.map((entry) => [entry.key, serviceOf(entry)]));
    const perService = countBy(rest, (entry) => services.get(entry.key));
    return rest.filter((entry) => {
        const service = services.get(entry.key);
        if (service === undefined || (perService.get(service) ?? 0) < SERVICE_MIN) {
            return true;
        }
        groups.set(entry.key, named(`service`, service));
        return false;
    });
};

// 6: a prefix the names share, among the names nothing above placed; a connection's id is no name a person spelled.
const byName = (rest: readonly Entry[], groups: Map<string, SecretGroup>): void => {
    const names = rest.filter((entry) => entry.kind !== `capability`);
    const perNamespace = countBy(names, (entry) => namespaceOf(entry.key));
    const sharedNamespace = (key: string): string | undefined => {
        const namespace = namespaceOf(key);
        return namespace !== undefined && (perNamespace.get(namespace.toLowerCase()) ?? 0) >= NAMESPACE_MIN ? namespace : undefined;
    };
    const perFirstWord = countBy(
        names.filter((entry) => sharedNamespace(entry.key) === undefined),
        (entry) => firstWordOf(entry.key),
    );
    const sharedFirstWord = (key: string): string | undefined => {
        const word = firstWordOf(key);
        return word !== undefined && (perFirstWord.get(word.toLowerCase()) ?? 0) >= FIRST_WORD_MIN ? word : undefined;
    };
    for (const entry of names) {
        const prefix = sharedNamespace(entry.key) ?? sharedFirstWord(entry.key);
        if (prefix !== undefined) {
            groups.set(entry.key, named(`name`, prefix));
        }
    }
};

/** Every entry's group, by its inventory key. */
export const secretGroups = (entries: readonly Entry[], facts: SecretGroupFacts = {}): Map<string, SecretGroup> => {
    const groups = new Map<string, SecretGroup>();
    const stackOf = stacksByName(facts.stacks);
    const unplaced: Entry[] = [];
    for (const entry of entries) {
        const own = ownGroup(entry, facts, stackOf);
        if (own === undefined) {
            unplaced.push(entry);
        } else {
            groups.set(entry.key, own);
        }
    }
    const rest = byService(unplaced, groups);
    byName(rest, groups);
    // 7: what nothing placed.
    for (const entry of rest) {
        if (!groups.has(entry.key)) {
            groups.set(entry.key, builtIn(entry.kind === `capability` ? `connections` : `other`));
        }
    }
    return groups;
};

/** The entries with their groups joined on. */
export const withSecretGroups = <T extends Entry>(entries: readonly T[], facts: SecretGroupFacts = {}): (T & { group?: SecretGroup })[] => {
    const groups = secretGroups(entries, facts);
    return entries.map((entry) => {
        const group = groups.get(entry.key);
        return group === undefined ? entry : { ...entry, group };
    });
};
