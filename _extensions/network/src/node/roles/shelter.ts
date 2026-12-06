import {
    canonicalJson,
    checkEnvelope,
    envelopeId,
    InboxBodySchema,
    type Json,
    laneOf,
    PushBodySchema,
    type SignedLabel,
    statementId,
} from "@intentic/network-protocol";
import { z } from "zod";
import { resolveLocator } from "../authors.js";
import type { DeliverBody, DeliverOutcome, VerifiedDelivery } from "../deliver.js";
import { mergeKeySet } from "../key-sets.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import type { SelfAuthor } from "../self.js";
import { suiteVerify } from "../suite-verify.js";
import type { Labels } from "./labels.js";
import { authorsNamed, type RoleSettings } from "./role-settings.js";
import type { RoleStore } from "./role-store.js";
import { checkSigned } from "./signed.js";

/* THE SHELTER: the write target and inbox of the authors it admits, so they can sleep. With `roleShelter` on it admits
   the authors `shelterAuthors` names (an author id as it is; a host or domain resolved to the author whose node it is,
   kept ten minutes). Admission by rent is for later. For those authors:
   - `POST push` takes their own envelopes and new statements of their key sets, under a request the author signed;
     each envelope is checked against the key set before it is kept, and refused one by one, saying why; what an
     author's records take down or replace is husked here as any holder husks it (node-store.ts);
   - the read doors serve what they pushed while they sleep, as every holder serves what it holds;
   - `POST deliver` for one of them is held in its inbox (and, when public, kept and indexed, so replies show while the
     author sleeps) until the author pulls it with `POST inbox`, a signed request, and acknowledges it;
   - storage is bounded: SHELTER_LIMITS per author and per inbox; past it a push is refused and a delivery told to retry.
   An author the owner refused is refused, with the label it signed. */

export const SHELTER_LIMITS = { authorBytes: 64 * 1024 * 1024, inboxCount: 1000, inboxBytes: 16 * 1024 * 1024 } as const;
const RESOLVED_KEPT_MS = 10 * 60_000;
const RESOLVE_DEADLINE_MS = 20_000;
// How long a sender is asked to wait before it tries a full inbox again.
const FULL_RETRY_S = 60 * 60;

export interface ShelterDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly self: SelfAuthor;
    readonly settings: () => Promise<Pick<RoleSettings, `roleShelter` | `shelterAuthors`>>;
    readonly net: Pick<NodeNet, `get` | `resolve`>;
    readonly labels: Labels;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

// A door's answer: its status and JSON body, and any header it adds.
export interface DoorAnswer {
    readonly status: number;
    readonly body: Json;
    readonly headers?: Readonly<Record<string, string>> | undefined;
}

// Who the shelter admits now: each author with how the owner named it, and the names that resolved to no author.
export interface Admitted {
    readonly authors: ReadonlyMap<string, string>;
    readonly unresolved: readonly { readonly named: string; readonly problem: string }[];
}

const NONE: Admitted = { authors: new Map(), unresolved: [] };
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const refusal = (status: number, error: string, label?: SignedLabel): DoorAnswer => ({ status, body: asJson(label === undefined ? { error } : { error, label }) });
const RawBodySchema = z.record(z.string(), z.json());

// The names in `shelterAuthors` as authors; a locator that cannot be checked now keeps the author it resolved to before.
const resolveNamed = async (deps: ShelterDeps, text: string, before: Admitted | undefined): Promise<Admitted> => {
    const named = authorsNamed(text);
    const authors = new Map(named.ids.map((id) => [id, id]));
    const unresolved: { named: string; problem: string }[] = [];
    for (const locator of named.locators) {
        const located = await resolveLocator({ store: deps.node, net: deps.net, now: deps.now }, locator, AbortSignal.timeout(RESOLVE_DEADLINE_MS)).catch((error: Error) => ({ ok: false as const, reason: error.message }));
        const earlier = [...(before?.authors ?? [])].find(([, name]) => name === locator)?.[0];
        if (located.ok) {
            authors.set(located.value.author, locator);
        } else if (earlier === undefined) {
            unresolved.push({ named: locator, problem: located.reason });
        } else {
            authors.set(earlier, locator);
        }
    }
    return { authors, unresolved };
};

// One pushed envelope: the requester's own, verified, within the bound, then kept; or why not.
const takePushed = (deps: ShelterDeps, author: string, envelope: z.infer<typeof PushBodySchema>[`envelopes`][number], state: Parameters<typeof checkEnvelope>[1]): string | undefined => {
    const { node, roles } = deps;
    if (envelope.head.author !== author) {
        return `it is not ${author}'s own envelope`;
    }
    const checked = checkEnvelope(envelope, state, suiteVerify);
    if (!checked.ok) {
        return checked.reason;
    }
    if (!node.has(checked.value.id) && roles.heldBytes(author) + canonicalJson(envelope).length > SHELTER_LIMITS.authorBytes) {
        return `this shelter holds as much of ${author} as it keeps for one author`;
    }
    node.accept(checked.value, { via: `push`, receivedAt: deps.now() });
    return undefined;
};

// What the doors share: the deps, and why an author may not use them.
interface Gate {
    readonly deps: ShelterDeps;
    readonly admissionProblem: (author: string) => Promise<DoorAnswer | undefined>;
}

// POST push: an admitted author's own envelopes and statements, under its signed request.
const pushDoor = async ({ deps, admissionProblem }: Gate, raw: Json): Promise<DoorAnswer> => {
    const fields = RawBodySchema.safeParse(raw);
    const body = PushBodySchema.safeParse(raw);
    if (!fields.success || !body.success) {
        return refusal(400, `a push is { request, envelopes, statements? }: ${body.error?.issues[0]?.message ?? `malformed`}`);
    }
    const self = await deps.self.ensure();
    const { author } = body.data.request.request;
    const problem = await admissionProblem(author);
    if (problem !== undefined) {
        return problem;
    }
    const signed = checkSigned({ node: deps.node, roles: deps.roles, now: deps.now }, { raw: fields.data, path: `push`, holder: self.author, carried: body.data.statements });
    if (!signed.ok) {
        return refusal(401, signed.reason);
    }
    const merged = mergeKeySet(deps.node, author, body.data.statements ?? [], deps.now());
    const set = merged.ok ? merged.value : signed.value.set;
    const used = new Set(set.used.map(statementId));
    const dropped = new Map(set.dropped.map((each) => [each.id, each]));
    const accepted: string[] = [];
    const refused: { id: string; reason: string }[] = [];
    for (const statement of body.data.statements ?? []) {
        const id = statementId(statement);
        if (used.has(id)) {
            accepted.push(id);
        } else {
            const why = dropped.get(id);
            refused.push({ id, reason: (why === undefined ? `it is not part of ${author}'s key set as it stands` : `${why.kind}: ${why.reason}`).slice(0, 500) });
        }
    }
    for (const envelope of body.data.envelopes) {
        const why = takePushed(deps, author, envelope, set.state);
        if (why === undefined) {
            accepted.push(envelopeId(envelope));
        } else {
            refused.push({ id: envelopeId(envelope), reason: why.slice(0, 500) });
        }
    }
    return { status: 200, body: asJson({ accepted, refused }) };
};

// POST inbox: what waits for an admitted author, oldest first, after dropping what it acknowledged.
const inboxDoor = async ({ deps, admissionProblem }: Gate, raw: Json): Promise<DoorAnswer> => {
    const fields = RawBodySchema.safeParse(raw);
    const body = InboxBodySchema.safeParse(raw);
    if (!fields.success || !body.success) {
        return refusal(400, `an inbox pull is { request, cursor?, limit?, ack? }: ${body.error?.issues[0]?.message ?? `malformed`}`);
    }
    const self = await deps.self.ensure();
    const { author } = body.data.request.request;
    const problem = await admissionProblem(author);
    if (problem !== undefined) {
        return problem;
    }
    const signed = checkSigned({ node: deps.node, roles: deps.roles, now: deps.now }, { raw: fields.data, path: `inbox`, holder: self.author });
    if (!signed.ok) {
        return refusal(401, signed.reason);
    }
    deps.roles.ack(author, body.data.ack ?? []);
    const after = Number(body.data.cursor ?? `0`);
    const rows = deps.roles.inboxPage(author, Number.isSafeInteger(after) ? after : 0, body.data.limit + 1);
    const shown = rows.slice(0, body.data.limit);
    const items = shown.map(({ seq: _seq, ...delivery }) => delivery);
    const last = shown.at(-1);
    return { status: 200, body: asJson(rows.length > body.data.limit && last !== undefined ? { items, cursor: String(last.seq) } : { items }) };
};

// A delivery for an author sheltered here, checked by the deliver door: held in its inbox, and a public one kept and
// indexed too, so what answers the author shows while it sleeps.
const holdDelivery = (deps: ShelterDeps, body: DeliverBody, verified: VerifiedDelivery): DeliverOutcome => {
    const { node, roles } = deps;
    const { id } = verified.checked;
    const size = roles.inboxSize(body.to);
    const envelope = canonicalJson(body.envelope);
    if (size.count >= SHELTER_LIMITS.inboxCount || size.bytes + envelope.length > SHELTER_LIMITS.inboxBytes) {
        return { ok: false, status: 429, error: `${body.to}'s inbox here is full until it pulls it; try again later`, retryAfterS: FULL_RETRY_S };
    }
    const sender = body.envelope.head.author;
    const stored = node.transaction(() => {
        mergeKeySet(node, sender, verified.statements, deps.now());
        if (laneOf(body.envelope.head) === `public`) {
            node.accept(verified.checked, { via: `deliver`, receivedAt: deps.now() });
        }
        // One its sender already took down or replaced, as this node holds its records, is not held for the author.
        const gone = node.held(id)?.husk === true || node.deletionNaming(sender, id);
        return !gone && roles.holdDelivery(body.to, id, envelope, verified.statements, deps.now());
    });
    return { ok: true, id, stored };
};

export const createShelter = (deps: ShelterDeps) => {
    let kept: (Admitted & { readonly text: string; readonly at: number }) | undefined;
    let resolving: Promise<Admitted> | undefined;

    const admitted = async (): Promise<Admitted> => {
        const settings = await deps.settings();
        if (!settings.roleShelter) {
            return NONE;
        }
        if (kept !== undefined && kept.text === settings.shelterAuthors && deps.now() - kept.at < RESOLVED_KEPT_MS) {
            return kept;
        }
        resolving ??= resolveNamed(deps, settings.shelterAuthors, kept).finally(() => {
            resolving = undefined;
        });
        const found = await resolving;
        kept = { ...found, text: settings.shelterAuthors, at: deps.now() };
        return kept;
    };

    const gate: Gate = {
        deps,
        admissionProblem: async (author) => {
            if (!(await deps.settings()).roleShelter) {
                return refusal(404, `this sandbox is not a shelter`);
            }
            const refused = await deps.labels.refusedAuthor(author);
            if (refused !== undefined) {
                return refusal(403, `this shelter refuses ${author}`, await deps.labels.labelFor(refused.subject));
            }
            return (await admitted()).authors.has(author) ? undefined : refusal(403, `this shelter does not admit ${author}`);
        },
    };

    return {
        admitted,
        shelters: async (author: string): Promise<boolean> => (await admitted()).authors.has(author) && (await deps.labels.refusedAuthor(author)) === undefined,
        push: (raw: Json): Promise<DoorAnswer> => pushDoor(gate, raw),
        inbox: (raw: Json): Promise<DoorAnswer> => inboxDoor(gate, raw),
        hold: async (body: DeliverBody, verified: VerifiedDelivery): Promise<DeliverOutcome> => holdDelivery(deps, body, verified),
    };
};
