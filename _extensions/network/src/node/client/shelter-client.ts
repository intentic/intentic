import { randomBytes } from "node:crypto";
import type { IdentityReach } from "@intentic/extension-api";
import {
    buildRequest,
    canonicalJson,
    CatalogAnswerSchema,
    type Envelope,
    fail,
    HeadsAnswerSchema,
    InboxAnswerSchema,
    isHusk,
    type Json,
    type KeyStatement,
    pass,
    PushAnswerSchema,
    rangesHave,
    RefusalSchema,
    sheltersOf,
    STATEMENTS_CARRIED_MAX,
    statementId,
    type Verdict,
} from "@intentic/network-protocol";
import { z } from "zod";
import type { ShelterLink } from "../../wire.js";
import { doorAt, type Holder, holderOfUrl, keysAt, PERSON_KEY, readDoor } from "../authors.js";
import { verifiedOf } from "../deliver.js";
import { mergeKeySet } from "../key-sets.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import type { RoleStore } from "../roles/role-store.js";
import { deviceSigner, type Self, type SelfAuthor } from "../self.js";
import { checkPageAt } from "./holders.js";

/* THIS AUTHOR AND ITS SHELTERS, the ones its `Person/self` lists (first preferred), so it can sleep:
   - after every write, and right before the sandbox sleeps (`api.sleep.beforeSleep`), each shelter is asked what it
     holds of this author (`heads`, `keys`), and whatever it lacks is pushed (`push`: up to 64 envelopes and under 900 KB a
     request, the sandbox door's ceiling being 1 MB, with the statements of the key set it lacks, at most 32 a request,
     in the order they rest on each other), under a request this sandbox's device key signs for that shelter. Only whole
     envelopes are pushed (a write door carries no husk): a count this node holds only as a husk stays a gap there;
   - when awake, in the poll the "Read Network sources" automation runs, each shelter's inbox is pulled (`inbox`, a signed
     request), every delivery checked against its sender's key set and kept as a delivery to this node would be, and
     acknowledged so the shelter drops it.
   A shelter is known by its signed catalog, checked against its own key set, before anything is signed for it. What each
   shelter holds, when it was last reached, and what went wrong, is kept (node4_shelters) for the Published tab. */

const PUSH_ENVELOPES = 64;
const PUSH_BYTES = 900 * 1024;
const INBOX_PAGE = 100;
const INBOX_ROUNDS = 20;
const PUSH_DEADLINE_MS = 60_000;

export interface ShelterClientDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly self: SelfAuthor;
    readonly identity: IdentityReach;
    readonly net: Pick<NodeNet, `get` | `post`>;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));

// The shelters an author's `Person/self` lists, as this node holds it, first preferred.
const sheltersListed = (node: NodeStore, author: string): Holder[] => {
    const person = node.currentRecord(author, PERSON_KEY);
    return person === undefined ? [] : sheltersOf(person.record).flatMap((url) => holderOfUrl(url) ?? []);
};

// The shelter's author id, from its catalog checked against its own key set and mounted where it was asked.
const holderIdOf = async (deps: ShelterClientDeps, shelter: Holder, signal: AbortSignal): Promise<Verdict<string>> => {
    const catalog = await readDoor(deps.net, shelter, `catalog`, {}, CatalogAnswerSchema, signal);
    if (!catalog.ok) {
        return catalog;
    }
    if (catalog.value.page.catalog.url !== shelter.url) {
        return fail(`${shelter.url} answers with the catalog of a holder at ${catalog.value.page.catalog.url}`);
    }
    const checked = await checkPageAt(deps, catalog.value.page, signal, true);
    return checked.ok ? pass(checked.value.holder) : fail(`${shelter.url}'s catalog does not check out: ${checked.reason}`);
};

// What a shelter lacks of this author: the statements of its key set, and the envelopes at counts it does not hold.
const missingAt = async (deps: ShelterClientDeps, self: Self, shelter: Holder, signal: AbortSignal): Promise<Verdict<{ readonly statements: KeyStatement[]; readonly envelopes: Envelope[]; readonly held: number; readonly known: number }>> => {
    const heads = await readDoor(deps.net, shelter, `heads`, { authors: self.author }, HeadsAnswerSchema, signal);
    if (!heads.ok) {
        return heads;
    }
    const keys = await keysAt(deps, shelter, self.author, signal);
    const theirs = new Set((keys.ok ? keys.value : []).map(statementId));
    const statements = self.set.used.filter((statement) => !theirs.has(statementId(statement)));
    const theirHeads = new Map((heads.value.heads.find((each) => each.author === self.author)?.keys ?? []).map((head) => [head.key, head.held]));
    const envelopes: Envelope[] = [];
    let held = 0;
    let known = 0;
    for (const { key } of deps.node.heads(self.author).keys) {
        const ours = deps.node.heldCounts(self.author, key);
        known += ours.length;
        for (const count of ours) {
            if (rangesHave(theirHeads.get(key) ?? [], count)) {
                held += 1;
            } else {
                envelopes.push(...deps.node.served(self.author, key, `public`, count, count).flatMap((served) => (isHusk(served) ? [] : [served])));
            }
        }
    }
    return pass({ statements, envelopes, held, known });
};

// One push as it is filled: the statements ride in the first ones, at most STATEMENTS_CARRIED_MAX each.
interface Batch {
    statements?: KeyStatement[];
    envelopes: Envelope[];
    bytes: number;
}

// The envelopes cut into pushes a shelter takes at once, each as the rest of the body its request signs.
const batchesOf = (statements: readonly KeyStatement[], envelopes: readonly Envelope[]): Record<string, Json>[] => {
    const chunks: KeyStatement[][] = [];
    for (let at = 0; at < statements.length; at += STATEMENTS_CARRIED_MAX) {
        chunks.push(statements.slice(at, at + STATEMENTS_CARRIED_MAX));
    }
    const last = chunks.pop();
    const batches: Batch[] = chunks.map((chunk) => ({ statements: chunk, envelopes: [], bytes: 0 }));
    let current: Batch = last === undefined ? { envelopes: [], bytes: 0 } : { statements: last, envelopes: [], bytes: canonicalJson(last).length };
    for (const envelope of envelopes) {
        const size = canonicalJson(envelope).length;
        if (current.envelopes.length > 0 && (current.envelopes.length >= PUSH_ENVELOPES || current.bytes + size > PUSH_BYTES)) {
            batches.push(current);
            current = { envelopes: [], bytes: 0 };
        }
        current.envelopes.push(envelope);
        current.bytes += size;
    }
    if (current.envelopes.length > 0 || current.statements !== undefined) {
        batches.push(current);
    }
    return batches.map((batch): Record<string, Json> => (batch.statements === undefined ? { envelopes: asJson(batch.envelopes) } : { envelopes: asJson(batch.envelopes), statements: asJson(batch.statements) }));
};

// A signed request for a door at a shelter, over the rest of the body, posted; the answer's body, or why not.
const signedPost = async (deps: ShelterClientDeps, self: Self, shelter: Holder, holder: string, path: `push` | `inbox`, rest: Readonly<Record<string, Json>>, signal: AbortSignal): Promise<Verdict<Json | undefined>> => {
    const request = await buildRequest(
        { method: `POST`, path, holder, author: self.author, signer: self.signer, at: new Date(deps.now()).toISOString(), nonce: randomBytes(16).toString(`hex`), rest },
        deviceSigner(deps.identity, self.signer),
    );
    const answer = await deps.net.post(shelter.host, doorAt(shelter, path), asJson({ request, ...rest }), signal).catch((error: Error) => error);
    if (answer instanceof Error) {
        return fail(`${shelter.url} did not answer: ${answer.message}`);
    }
    return answer.status === 200 ? pass(answer.body) : fail(`${shelter.url}${path} refused: ${RefusalSchema.safeParse(answer.body).data?.error ?? `HTTP ${answer.status}`}`);
};

// One shelter brought up to date with what this node holds of its own author.
const pushTo = async (deps: ShelterClientDeps, self: Self, shelter: Holder, signal: AbortSignal): Promise<void> => {
    const reached = (found: Partial<Omit<ShelterLink, `url`>>): void => deps.roles.reachedShelter(shelter.url, found);
    const holder = await holderIdOf(deps, shelter, signal);
    if (!holder.ok) {
        reached({ error: holder.reason });
        return;
    }
    const missing = await missingAt(deps, self, shelter, signal);
    if (!missing.ok) {
        reached({ holder: holder.value, error: missing.reason });
        return;
    }
    const problems: string[] = [];
    for (const rest of batchesOf(missing.value.statements, missing.value.envelopes)) {
        const answer = await signedPost(deps, self, shelter, holder.value, `push`, rest, signal);
        const parsed = answer.ok ? PushAnswerSchema.safeParse(answer.value) : undefined;
        if (!answer.ok || parsed?.success !== true) {
            problems.push(answer.ok ? `${shelter.url}push answered something that is not a push's answer` : answer.reason);
            break;
        }
        problems.push(...parsed.data.refused.slice(0, 3).map((each) => `${shelter.url} refused ${each.id.slice(0, 12)}…: ${each.reason}`));
    }
    // What it holds now, asked again.
    const after = await missingAt(deps, self, shelter, signal);
    const counted = after.ok ? after.value : missing.value;
    reached({ holder: holder.value, held: counted.held, known: counted.known, pushedAt: deps.now(), error: problems.length === 0 ? null : problems.join(`; `).slice(0, 1000) });
};

// What one inbox page left: the ids to acknowledge, and how many deliveries were kept.
interface Taken {
    readonly ack: string[];
    readonly kept: number;
}

// One page of deliveries kept, each checked as a delivery here would be.
const takeDeliveries = (deps: ShelterClientDeps, self: Self, shelter: Holder, items: z.infer<typeof InboxAnswerSchema>[`items`]): Taken => {
    let kept = 0;
    for (const item of items) {
        const verified = verifiedOf(deps.node, self.author, item);
        if (`checked` in verified) {
            deps.node.transaction(() => {
                mergeKeySet(deps.node, item.envelope.head.author, verified.statements, deps.now());
                deps.node.accept(verified.checked, { via: shelter.url, receivedAt: deps.now() });
            });
            kept += 1;
        } else if (!verified.ok) {
            deps.log(`intentic-network/4: dropped a delivery from ${shelter.url}: ${verified.error}`);
        }
    }
    return { ack: items.map((item) => item.id), kept };
};

// One shelter's inbox pulled, page by page, each page acknowledged with the next request so the shelter drops it.
const pullFrom = async (deps: ShelterClientDeps, self: Self, shelter: Holder, signal: AbortSignal): Promise<void> => {
    const holder = await holderIdOf(deps, shelter, signal);
    if (!holder.ok) {
        deps.roles.reachedShelter(shelter.url, { error: holder.reason });
        return;
    }
    let ack: string[] = [];
    let pulled = 0;
    for (let round = 0; round < INBOX_ROUNDS; round++) {
        const rest: Record<string, Json> = ack.length === 0 ? { limit: INBOX_PAGE } : { limit: INBOX_PAGE, ack };
        const answer = await signedPost(deps, self, shelter, holder.value, `inbox`, rest, signal);
        const page = answer.ok ? InboxAnswerSchema.safeParse(answer.value) : undefined;
        if (!answer.ok || page?.success !== true) {
            deps.roles.reachedShelter(shelter.url, { holder: holder.value, error: answer.ok ? `${shelter.url}inbox answered something that is not an inbox page` : answer.reason });
            return;
        }
        const taken = takeDeliveries(deps, self, shelter, page.data.items);
        ack = taken.ack;
        pulled += taken.kept;
        if (page.data.items.length === 0) {
            break;
        }
    }
    deps.roles.reachedShelter(shelter.url, { holder: holder.value, pulledAt: deps.now(), pulled: (deps.roles.shelter(shelter.url)?.pulled ?? 0) + pulled, error: null });
};

export const createShelterClient = (deps: ShelterClientDeps) => {
    let running: Promise<void> | undefined;
    let again = false;

    // This author's shelters now, and the ones it no longer lists forgotten.
    const shelters = (self: Self): Holder[] => {
        const listed = sheltersListed(deps.node, self.author);
        deps.roles.keepShelters(listed.map((holder) => holder.url));
        return listed;
    };

    const pushAll = async (signal: AbortSignal): Promise<void> => {
        const self = await deps.self.ensure();
        for (const shelter of shelters(self)) {
            await pushTo(deps, self, shelter, signal).catch((error: Error) => deps.roles.reachedShelter(shelter.url, { error: error.message }));
        }
    };

    return {
        pushAll,
        // Every shelter's inbox pulled, after pushing what each lacks.
        sync: async (signal: AbortSignal): Promise<void> => {
            await pushAll(signal);
            const self = await deps.self.ensure();
            for (const shelter of shelters(self)) {
                await pullFrom(deps, self, shelter, signal).catch((error: Error) => deps.roles.reachedShelter(shelter.url, { error: error.message }));
            }
        },
        // A write happened: what the shelters lack is pushed in the background, one pass at a time.
        kick: (): void => {
            if (running !== undefined) {
                again = true;
                return;
            }
            running = (async () => {
                do {
                    again = false;
                    await pushAll(AbortSignal.timeout(PUSH_DEADLINE_MS)).catch((error: Error) => deps.log(`intentic-network/4: pushing to the shelters failed: ${error.message}`));
                } while (again);
            })().finally(() => {
                running = undefined;
            });
        },
        // The background push running now, settled.
        idle: async (): Promise<void> => {
            await running;
        },
        // The shelters this author lists, as last reached, first preferred.
        links: (): ShelterLink[] => {
            const author = deps.self.author();
            if (author === undefined) {
                return [];
            }
            return sheltersListed(deps.node, author).map(
                (holder) => deps.roles.shelter(holder.url) ?? { url: holder.url, holder: null, held: 0, known: 0, pushedAt: null, pulledAt: null, pulled: 0, error: null },
            );
        },
    };
};
