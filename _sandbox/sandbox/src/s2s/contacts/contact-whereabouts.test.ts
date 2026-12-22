import { type IdentityFacts, type ResolvedAddress, type S2sKeySetV2, signIdentity, vouchFor } from "@intentic/sandbox-contract/s2s";
import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { type S2sContactNotice, S2sGrantsSchema, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { createWhereabouts, followed, type LocateDeps } from "./contact-whereabouts.js";
import { type ContactRow, contactOf, namesOf } from "./contacts-store.js";

// Which documents a contact follows, and what that changes of its row; what looking for a lost one asks, in which order,
// and how often. Two whole sandboxes doing it over HTTP: tests/s2s-whereabouts.integration.test.ts.

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const OLD = "sandbox-old.example";
const NEW = "sandbox-new.example";
const DOMAIN = "ops.acme.example";
const key = keySetFor("ops");
const next = keySetFor("ops-next");
const stranger = keySetFor("stranger");
const RECOVERY = `isr2:${"a".repeat(52)}`;
const OTHER_RECOVERY = `isr2:${"b".repeat(52)}`;

const documentOf = (facts: Partial<IdentityFacts> = {}, keys: S2sKeySetV2 = key, prev?: SandboxIdentity["prev"]): SandboxIdentity =>
    signIdentity({ sandbox: "ops-id", name: "ops", host: OLD, domains: [], issuedAt: NOW, ...facts }, keys, prev);
const vouched = (facts: Partial<IdentityFacts> = {}): SandboxIdentity => documentOf(facts, next, vouchFor("ops-id", next, { by: "key", keySet: key }, NOW));

const rowOf = (fields: Partial<ContactRow> = {}): ContactRow => ({
    id: "c-ops",
    address: OLD,
    document: documentOf(),
    scope: { kind: "sandbox" },
    state: "accepted",
    grants: S2sGrantsSchema.parse({ operate: true }),
    notices: [],
    origin: "request",
    vouchedSandbox: "ops-id",
    createdAt: NOW,
    updatedAt: NOW,
    ...fields,
});

const AT = NOW + HOUR;
const named = (address: string) => ({ address, named: true });
const found = (address: string) => ({ address, named: false });
const move = (from: string, to: string): S2sContactNotice => ({ kind: "moved", at: AT, from, to, seen: false });

describe("a document followed on a contact's row", () => {
    test("the same key at another host moves the contact there, keeping everything it was granted", () => {
        const document = documentOf({ host: NEW, issuedAt: AT });
        expect(followed(rowOf(), document, named(NEW), AT)).toEqual({ ...rowOf(), address: NEW, document, notices: [move(OLD, NEW)], updatedAt: AT });
    });

    test("a host is taken from a fetch, never from a document handed over, and another key's document from neither", () => {
        const row = rowOf();
        expect(followed(row, documentOf({ host: NEW, issuedAt: AT }), undefined, AT)).toBe(row);
        expect(followed(row, documentOf({ issuedAt: AT }, stranger), named(OLD), AT)).toBe(row);
        // The very document it is pinned to is no news.
        expect(followed(row, row.document, named(OLD), AT)).toBe(row);
    });

    test("an own domain stays its address while the document lists it, whatever host it leads to; dropped, the host is its address", () => {
        const row = rowOf({ address: DOMAIN, document: documentOf({ domains: [DOMAIN] }) });
        const still = documentOf({ host: NEW, domains: [DOMAIN], issuedAt: AT });
        expect(followed(row, still, named(NEW), AT)).toMatchObject({ address: DOMAIN, document: { host: NEW }, notices: [] });
        expect(followed(row, documentOf({ host: NEW, issuedAt: AT }), named(NEW), AT)).toMatchObject({ address: NEW, notices: [move(DOMAIN, NEW)] });
    });

    test("found by looking, an older document of the same key is left alone: whoever has the old address may be serving it", () => {
        const row = rowOf({ address: NEW, document: documentOf({ host: NEW, issuedAt: AT }) });
        const kept = documentOf({ host: OLD, issuedAt: NOW });
        expect(followed(row, kept, found(OLD), AT)).toBe(row);
        // The key itself saying it is there again is another matter, its clock set back or not.
        expect(followed(row, kept, named(OLD), AT)).toMatchObject({ address: OLD });
    });

    test("a vouched key is pinned with its notice, together with its new host, and lifts a hold", () => {
        const held = rowOf({ state: "key-changed", heldFrom: "pending-out", pending: documentOf({}, stranger) });
        const document = vouched({ host: NEW, issuedAt: AT });
        const after = followed(held, document, named(NEW), AT);
        expect(after).toMatchObject({ state: "pending-out", address: NEW, document });
        expect(after.notices).toEqual([{ kind: "rotated", at: AT, from: key.fingerprint, to: next.fingerprint, seen: false }, move(OLD, NEW)]);
        expect([after.pending, after.heldFrom]).toEqual([undefined, undefined]);
    });

    test("the recovery key pinned stays while the key is the same, and is the new document's once a vouched key replaced it", () => {
        const row = rowOf({ document: documentOf({ recovery: RECOVERY }) });
        const changed = followed(row, documentOf({ recovery: OTHER_RECOVERY, issuedAt: AT }), undefined, AT);
        expect(changed).toMatchObject({ recovery: RECOVERY, document: { recovery: OTHER_RECOVERY } });
        expect(followed(changed, documentOf({ recovery: RECOVERY, issuedAt: AT + 1 }), undefined, AT).recovery).toBeUndefined();
        expect(followed(changed, vouched({ recovery: OTHER_RECOVERY, issuedAt: AT + 1 }), undefined, AT)).toMatchObject({ document: { recovery: OTHER_RECOVERY } });
        expect(followed(changed, vouched({ recovery: OTHER_RECOVERY, issuedAt: AT + 1 }), undefined, AT).recovery).toBeUndefined();
        expect(followed(rowOf(), documentOf({ recovery: RECOVERY, issuedAt: AT }), undefined, AT)).toMatchObject({ document: { recovery: RECOVERY } });
    });

    test("naming another sandbox id loses the one somebody else vouched for, never the contact", () => {
        const after = followed(rowOf(), documentOf({ sandbox: "ops-again", issuedAt: AT }), undefined, AT);
        expect(after).toMatchObject({ id: "c-ops", state: "accepted", document: { sandbox: "ops-again" } });
        expect(after.vouchedSandbox).toBeUndefined();
    });

    test("a contact that keeps moving keeps its latest moves only, and every other notice", () => {
        let row = rowOf({ notices: [{ kind: "removed", at: NOW, seen: false }] });
        for (let turn = 0; turn < 14; turn += 1) {
            const host = `at-${turn}.example`;
            row = followed(row, documentOf({ host, issuedAt: AT + turn }), named(host), AT + turn);
        }
        expect(row.notices.map((notice) => notice.kind)).toEqual(["removed", ...Array.from({ length: 10 }, () => "moved" as const)]);
        expect(row.notices.at(-1)).toMatchObject({ from: "at-12.example", to: "at-13.example" });
    });
});

test("a document belongs to the contact whose key it carries or follows, never to the one at its address", () => {
    const rows = [rowOf({ id: "c-other", document: documentOf({}, stranger) }), rowOf({ id: "c-asked", state: "pending-out", address: NEW }), rowOf()];
    expect(contactOf(rows, documentOf({ host: "anywhere.example" }), { kind: "sandbox" })?.id).toBe("c-ops");
    expect(contactOf(rows, vouched(), { kind: "sandbox" })?.id).toBe("c-ops");
    expect(contactOf(rows, documentOf({}, next), { kind: "sandbox" })).toBeUndefined();
    expect(contactOf(rows, documentOf(), { kind: "person", person: "ada@acme.test" })).toBeUndefined();
});

test("a contact answers to its id, its keys and where it was, but not to an address another contact has now, nor to a domain it only lists", () => {
    const row = rowOf({
        address: NEW,
        document: documentOf({ host: NEW, domains: ["claimed.example"] }),
        notices: [{ ...move(OLD, "between.example") }, { ...move("between.example", NEW) }, { kind: "rotated", at: AT, from: next.fingerprint, to: key.fingerprint, seen: true }],
    });
    expect(namesOf(row, [row])).toEqual(["c-ops", key.fingerprint, OLD, "between.example", next.fingerprint]);
    const there = rowOf({ id: "c-there", address: OLD, document: documentOf({}, stranger) });
    expect(namesOf(row, [row, there])).toEqual(["c-ops", key.fingerprint, "between.example", next.fingerprint]);
});

describe("looking for a contact that is not where it was", () => {
    const harness = (row: ContactRow, answers: Readonly<Record<string, SandboxIdentity>>, listed: readonly string[] = []) => {
        const rows = new Map([[row.id, row]]);
        const asked: string[] = [];
        const kicked: string[] = [];
        const clock = { now: AT };
        const deps: LocateDeps = {
            store: {
                list: async () => [...rows.values()],
                change: async (id, change) => {
                    const held = rows.get(id);
                    const changed = held === undefined ? undefined : change(held);
                    if (changed !== undefined) {
                        rows.set(id, changed);
                    }
                    return changed;
                },
            },
            outbox: { kickContact: async (id) => void kicked.push(id) },
            resolve: async (address): Promise<ResolvedAddress> => {
                asked.push(address);
                const document = answers[address];
                return document === undefined ? { ok: false, code: "unreachable", message: `${address} did not answer` } : { ok: true, address, host: document.host, document };
            },
            listedAt: async () => {
                asked.push("the directory");
                return listed;
            },
            now: () => clock.now,
            logger: { info: () => undefined, warn: () => undefined },
        };
        return { whereabouts: createWhereabouts(deps), held: () => rows.get(row.id), asked, kicked, clock };
    };

    test("asks its domains, then the directory, and stops at the first that serves its key; what waited is sent", async () => {
        const row = rowOf({ document: documentOf({ domains: [DOMAIN] }) });
        const byDomain = harness(row, { [DOMAIN]: documentOf({ host: NEW, domains: [DOMAIN], issuedAt: AT }) }, [NEW]);
        expect((await byDomain.whereabouts.locate(row, "silent"))?.document.host).toBe(NEW);
        expect([byDomain.asked, byDomain.kicked]).toEqual([[DOMAIN], ["c-ops"]]);
        const byDirectory = harness(row, { [NEW]: documentOf({ host: NEW, issuedAt: AT }) }, [NEW]);
        expect((await byDirectory.whereabouts.locate(row, "silent"))?.address).toBe(NEW);
        expect(byDirectory.asked).toEqual([DOMAIN, "the directory", NEW]);
    });

    test("is done once an hour however often it is asked, and what it found is told again to one that still has the old row", async () => {
        const row = rowOf();
        const { whereabouts, asked, clock } = harness(row, { [NEW]: documentOf({ host: NEW, issuedAt: AT }) }, [NEW]);
        const both = await Promise.all([whereabouts.locate(row, "silent"), whereabouts.locate(row, "silent")]);
        expect(both.map((each) => each?.address)).toEqual([NEW, NEW]);
        const now = both[0];
        expect(now === undefined ? undefined : await whereabouts.locate(now, "silent")).toBeUndefined();
        expect(asked).toEqual(["the directory", NEW]);
        clock.now += HOUR;
        await whereabouts.locate(now ?? row, "silent");
        // Its new host is the silent one now, so the directory naming that again is nowhere else to ask.
        expect(asked).toEqual(["the directory", NEW, "the directory"]);
    });

    test("holds it for a person where another key answers in its place, but not for a directory's stray or a kept old document", async () => {
        const row = rowOf();
        const usurper = documentOf({ issuedAt: AT }, stranger);
        const taken = harness(row, { [OLD]: usurper });
        expect(await taken.whereabouts.locate(row, "not-it")).toBeUndefined();
        expect(taken.held()).toMatchObject({ state: "key-changed", heldFrom: "accepted", pending: usurper, document: row.document });
        const stray = harness(row, { [NEW]: documentOf({ host: NEW, issuedAt: AT }, stranger) }, [NEW]);
        expect(await stray.whereabouts.locate(row, "silent")).toBeUndefined();
        expect(stray.held()).toEqual(row);
        // A key it had before, its old document still served by somebody: no news of the contact.
        const rotated = rowOf({ document: vouched({ issuedAt: AT }) });
        const replayed = harness(rotated, { [OLD]: documentOf() });
        await replayed.whereabouts.locate(rotated, "not-it");
        expect(replayed.held()).toEqual(rotated);
    });
});
