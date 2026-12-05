import {
    CatalogAnswerSchema,
    checkCatalogPage,
    DOOR_MOUNT,
    fail,
    type KeyLog,
    type KeyStatement,
    KeysAnswerSchema,
    locatorBinds,
    pass,
    recordKey,
    SELF,
    sheltersOf,
    type Verdict,
} from "@intentic/network-protocol";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import type { z } from "zod";
import { heldKeyLog } from "./key-logs.js";
import type { NodeNet } from "./node-net.js";
import type { NodeStore } from "./node-store.js";
import { v2Of } from "./self.js";
import { suiteVerify } from "./suite-verify.js";

/* WHO AN AUTHOR IS AND WHERE ITS ENVELOPES ARE. An author is its author id; its key log says which device keys sign for
   it, and every holder serves that log (`GET keys`), so a reader merges what holders hand it and keeps what verifies
   (key-log.ts settles forks). A host is only a locator: a host or a domain resolved the s2s way is this author's own node
   when its catalog is signed by the author, it serves the author's key log, and the s2s identity document it serves names
   a key in force in that log. Then reads go, in order, to:
   - the author's own node (every locator proven here);
   - the shelters its `Person/self` lists, as this node holds that record;
   - any further holders the caller knows of.
   Every read goes through NodeNet, behind the public-host guard. */

export const PERSON_KEY = recordKey(`Person`, SELF);
const KEY_LOG_HOLDERS_MAX = 4;

// Where a holder's doors are: a host and the path they are mounted at, and the https address both make.
export interface Holder {
    readonly host: string;
    readonly mount: string;
    readonly url: string;
}

export const holderAt = (host: string): Holder => ({ host, mount: DOOR_MOUNT, url: `https://${host}${DOOR_MOUNT}` });

// A holder from the https address its doors are mounted at (a shelter's `ContactPoint.url`), or undefined for none.
export const holderOfUrl = (url: string): Holder | undefined => {
    if (!URL.canParse(url)) {
        return undefined;
    }
    const parsed = new URL(url);
    if (parsed.protocol !== `https:` || parsed.username !== `` || parsed.password !== `` || parsed.search !== `` || parsed.hash !== ``) {
        return undefined;
    }
    const mount = parsed.pathname.endsWith(`/`) ? parsed.pathname : `${parsed.pathname}/`;
    return { host: parsed.host, mount, url: `https://${parsed.host}${mount}` };
};

// A door's path at a holder, its query spelled from the values given.
export const doorAt = (holder: Holder, door: string, query: Readonly<Record<string, string | number | undefined>> = {}): string => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
        if (value !== undefined) {
            params.set(name, String(value));
        }
    }
    const search = params.toString();
    return `${holder.mount}${door}${search === `` ? `` : `?${search}`}`;
};

// One door read at a holder: its body parsed, or why not in words.
export const readDoor = async <T extends z.ZodType>(net: Pick<NodeNet, `get`>, holder: Holder, door: string, query: Readonly<Record<string, string | number | undefined>>, schema: T, signal: AbortSignal): Promise<Verdict<z.infer<T>>> => {
    const answer = await net.get(holder.host, doorAt(holder, door, query), signal).catch((error: Error) => error);
    if (answer instanceof Error) {
        return fail(`${holder.url} did not answer: ${answer.message}`);
    }
    if (answer.status !== 200) {
        return fail(`${holder.url}${door} answered HTTP ${answer.status}`);
    }
    const parsed = schema.safeParse(answer.body);
    return parsed.success ? pass(parsed.data) : fail(`${holder.url}${door} answered something that is not its door's answer`);
};

export interface AuthorsDeps {
    readonly store: NodeStore;
    readonly net: Pick<NodeNet, `get` | `resolve`>;
    readonly now: () => number;
}

// An author's key log from the statements this node holds and those the holders serve; the winning chain kept here.
export const keyLogFrom = async (deps: AuthorsDeps, author: string, holders: readonly Holder[], signal: AbortSignal): Promise<Verdict<KeyLog>> => {
    const fetched: KeyStatement[] = [];
    const problems: string[] = [];
    for (const holder of holders.slice(0, KEY_LOG_HOLDERS_MAX)) {
        const answer = await readDoor(deps.net, holder, `keys`, { author }, KeysAnswerSchema, signal);
        if (answer.ok && answer.value.author === author) {
            fetched.push(...answer.value.statements);
        } else if (!answer.ok) {
            problems.push(answer.reason);
        }
    }
    const log = heldKeyLog(deps.store, author, fetched);
    if (!log.ok) {
        return fail(problems.length === 0 ? `${author}'s key log does not verify: ${log.reason}` : `${author}'s key log could not be read: ${problems.join(`; `)}`);
    }
    deps.store.addStatements(author, log.value.chain, deps.now());
    return log;
};

// An author's own node, proven at a locator.
export interface Located {
    readonly author: string;
    // The address as normalized, and where its doors answer.
    readonly address: string;
    readonly host: string;
    readonly document: SandboxIdentityV2;
    readonly log: KeyLog;
}

// What a host or a domain is a locator for: the author its catalog is signed by, checked against the key log it serves
// and the s2s identity document it serves. The locator is kept for that author once it binds.
export const resolveLocator = async (deps: AuthorsDeps, address: string, signal: AbortSignal): Promise<Verdict<Located>> => {
    const resolved = await deps.net.resolve(address);
    if (!resolved.ok) {
        return fail(resolved.message);
    }
    const document = v2Of(resolved.document);
    if (document === undefined) {
        return fail(`${resolved.address} serves an s2s/1 identity; intentic-network/3 authors sign with s2s/2 keys`);
    }
    const holder = holderAt(resolved.host);
    const catalog = await readDoor(deps.net, holder, `catalog`, {}, CatalogAnswerSchema, signal);
    if (!catalog.ok) {
        return fail(`${resolved.address} serves no intentic-network/3 catalog (${catalog.reason})`);
    }
    const author = catalog.value.page.catalog.holder;
    const log = await keyLogFrom(deps, author, [holder], signal);
    if (!log.ok) {
        return log;
    }
    const page = checkCatalogPage(catalog.value.page, log.value.state, suiteVerify);
    if (!page.ok) {
        return fail(`${resolved.address}'s catalog is not signed by ${author}: ${page.reason}`);
    }
    if (!locatorBinds(log.value.state, document.keys)) {
        return fail(`the identity ${resolved.address} serves names no key in force in ${author}'s key log, so it is not that author's node`);
    }
    deps.store.bindLocator(author, resolved.host, deps.now());
    return pass({ author, address: resolved.address, host: resolved.host, document, log: log.value });
};

// Where to read an author: its own node, its shelters, then the extra holders given; each once.
export const holdersOf = (store: NodeStore, author: string, extra: readonly Holder[] = []): Holder[] => {
    const person = store.currentRecord(author, PERSON_KEY);
    const shelters = person === undefined ? [] : sheltersOf(person.record).flatMap((url) => holderOfUrl(url) ?? []);
    const seen = new Set<string>();
    return [...store.locators(author).map(holderAt), ...shelters, ...extra].filter((holder) => {
        const fresh = !seen.has(holder.url);
        seen.add(holder.url);
        return fresh;
    });
};

// Where a delivery to an author goes: the shelters its profile lists, else its own node.
export const inboxesOf = (store: NodeStore, author: string): Holder[] => {
    const person = store.currentRecord(author, PERSON_KEY);
    const shelters = person === undefined ? [] : sheltersOf(person.record).flatMap((url) => holderOfUrl(url) ?? []);
    return shelters.length > 0 ? shelters : store.locators(author).map(holderAt);
};
