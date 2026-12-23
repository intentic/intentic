import { SANDBOX_ROUTES } from "../index.js";
import { RAW_JSON_ROUTES } from "../protocol/raw/raw-json-routes.js";
import { RAW_ROUTE_LIST, RAW_ROUTES } from "../protocol/raw/raw-routes.js";
import { routeAddress, servedRoute } from "../protocol/routes.js";
import { LINK_TURNS_PER_HOUR_DEFAULT } from "./links.js";
import { NeedAskSchema, NeedSubjectSchema } from "./needs.js";
import {
    S2S_CALL_METHODS,
    S2S_CALLS,
    S2S_CLAIM_VALUE_MAX,
    S2S_CLAIMS_MAX,
    S2S_PAYLOAD_KINDS,
    S2S_REACTIONS_MAX,
    S2S_REFUSAL_CODES,
    S2S_REFUSAL_STATUS,
    S2sAddressSchema,
    S2sClaimsSchema,
    S2sContactScopeSchema,
    S2sGrantsSchema,
    S2sPayloadSchema,
    S2sTaskGrantSchema,
} from "./s2s.js";

// Every route by its address, a procedure's and a hand-written one's alike, with who reaches it.
const s2sRoutes = [...RAW_ROUTE_LIST, ...SANDBOX_ROUTES]
    .map((route) => [routeAddress(route), route.meta] as const)
    .filter(([key]) => key.includes(` /s2s/`) || key.endsWith(`/contact-bootstrap`));
const reach = (address: string) => s2sRoutes.find(([key]) => key === address)?.[1];

describe("grants", () => {
    it("default to messages only", () => {
        expect(S2sGrantsSchema.parse({})).toEqual({ message: true, report: false, records: false, operate: false, wake: false });
    });

    it("carry a task grant with the terms' defaults", () => {
        expect(S2sTaskGrantSchema.parse({})).toEqual({ approve: false, turnsPerHour: LINK_TURNS_PER_HOUR_DEFAULT });
        expect(S2sTaskGrantSchema.parse({ actsAs: `reviewer`, approve: true })).toEqual({ actsAs: `reviewer`, approve: true, turnsPerHour: LINK_TURNS_PER_HOUR_DEFAULT });
        expect(S2sTaskGrantSchema.safeParse({ turnsPerHour: 121 }).success).toBe(false);
    });
});

describe("addresses and scopes", () => {
    it("take a host, a domain, localhost with a port, and nothing uppercase or with a path", () => {
        for (const ok of [`0123456789ab.sandbox.example`, `ops.acme.example`, `localhost:8443`, `a.b:65535`]) {
            expect(S2sAddressSchema.safeParse(ok).success).toBe(true);
        }
        for (const bad of [`Ops.Example`, `ops.example/x`, `ops`, `https://ops.example`, `ops.example.`]) {
            expect(S2sAddressSchema.safeParse(bad).success).toBe(false);
        }
    });

    it("names the person of a person-scoped contact and nobody for a sandbox-scoped one", () => {
        expect(S2sContactScopeSchema.parse({ kind: `person`, person: `ada@acme.example` })).toEqual({ kind: `person`, person: `ada@acme.example` });
        expect(S2sContactScopeSchema.safeParse({ kind: `person` }).success).toBe(false);
    });
});

describe("payloads", () => {
    it("have one schema per kind the header may name, and refuse any other", () => {
        expect(S2S_PAYLOAD_KINDS.length).toBe(18);
        expect(S2sPayloadSchema.safeParse({ kind: `poll.vote` }).success).toBe(false);
        // Shared files moved: the news alone, never a path or a byte of them.
        expect(S2sPayloadSchema.parse({ kind: `files.changed`, paths: [`docs/a.md`] })).toEqual({ kind: `files.changed` });
        expect(S2sPayloadSchema.parse({ kind: `message`, text: `hi` })).toEqual({ kind: `message`, text: `hi`, attachments: [] });
        expect(S2sPayloadSchema.parse({ kind: `task.stop`, task: `r-1` })).toEqual({ kind: `task.stop`, task: `r-1` });
    });

    it("carry a report and a task in their own schemas' fields", () => {
        const report = { kind: `report`, project: `github.com/acme/app`, report: { kind: `detection`, title: `x`, fingerprint: `f`, message: `m` }, times: 2 };
        expect(S2sPayloadSchema.safeParse(report).success).toBe(true);
        // The project a pass used to carry rides the report itself.
        const { project: _project, ...unnamed } = report;
        expect(S2sPayloadSchema.safeParse(unnamed).success).toBe(false);
        expect(S2sPayloadSchema.parse({ kind: `task.request`, requestId: `r-1`, task: `do it` })).toEqual({ kind: `task.request`, requestId: `r-1`, task: `do it`, hops: 0 });
    });
});

describe("changes to a message", () => {
    const OF = `01901234-5678-7abc-8def-0123456789ab`;
    const reacted = (emojis: readonly string[]) => S2sPayloadSchema.safeParse({ kind: `message.reactions`, of: OF, emojis, at: 1 }).success;

    it("carry every reaction one side leaves, none for the last taken back, and only so many", () => {
        expect(reacted([])).toBe(true);
        expect(reacted([`👍`, `❤️`, `👨‍👩‍👧`, `👍🏽`, `🇵🇱`, `1️⃣`])).toBe(true);
        expect(reacted(Array.from({ length: S2S_REACTIONS_MAX + 1 }, (_, at) => String.fromCodePoint(0x1f600 + at)))).toBe(false);
    });

    it("take one emoji for a reaction, and no words, markup or two run together", () => {
        for (const bad of [``, `ok`, `1`, `#`, `👍👍`, `👍 `, `<b>`, `\u200d`, `\ufe0f`]) {
            expect([bad, reacted([bad])]).toEqual([bad, false]);
        }
    });

    it("carry an edit's words whole, with the message they are of and when", () => {
        const edit = { kind: `message.edit`, of: OF, text: `The build is **green**.`, at: 12 } as const;
        expect(S2sPayloadSchema.parse(edit)).toEqual(edit);
        expect(S2sPayloadSchema.safeParse({ ...edit, of: `m-1` }).success).toBe(false);
    });
});

describe("attestation payloads", () => {
    it("carry a request's claims and note, and an issued attestation whole, of a type this build reads or not", () => {
        const request = { kind: `attestation.request`, claims: { kind: `organisation`, over18: true, staff: 12 }, note: `we met in Gdańsk` } as const;
        expect(S2sPayloadSchema.parse(request)).toEqual(request);
        expect(S2sPayloadSchema.safeParse({ kind: `attestation.request`, claims: { Kind: `person` } }).success).toBe(false);
        const later = { kind: `attestation.issued`, attestation: { type: `zk-uniqueness`, v: 2, proof: `…` } } as const;
        expect(S2sPayloadSchema.parse(later)).toEqual(later);
        expect(S2sPayloadSchema.safeParse({ kind: `attestation.issued`, attestation: { v: 1 } }).success).toBe(false);
    });

    it("bound the claims by count, by a word's length and by their bytes whole", () => {
        const claims = (count: number, value: string) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`c${at}`, value]));
        expect(S2sClaimsSchema.safeParse(claims(S2S_CLAIMS_MAX, `x`)).success).toBe(true);
        expect(S2sClaimsSchema.safeParse(claims(S2S_CLAIMS_MAX + 1, `x`)).success).toBe(false);
        expect(S2sClaimsSchema.safeParse({ name: `x`.repeat(S2S_CLAIM_VALUE_MAX) }).success).toBe(true);
        expect(S2sClaimsSchema.safeParse({ name: `x`.repeat(S2S_CLAIM_VALUE_MAX + 1) }).success).toBe(false);
        // Six words of 120 characters come to 769 bytes of JSON, one past the bytes and well inside the count.
        expect(S2sClaimsSchema.safeParse(claims(6, `x`.repeat(S2S_CLAIM_VALUE_MAX))).success).toBe(false);
        expect(S2sClaimsSchema.safeParse({ ...claims(5, `x`.repeat(S2S_CLAIM_VALUE_MAX)), c5: `x`.repeat(S2S_CLAIM_VALUE_MAX - 1) }).success).toBe(true);
        expect(S2sClaimsSchema.safeParse({ "verified by": `x` }).success).toBe(false);
        expect(S2sClaimsSchema.safeParse({ nested: { a: 1 } }).success).toBe(false);
    });
});

describe("refusals", () => {
    it("answer a status for every code and never 401, which a sender reads as a daemon too old for the door", () => {
        expect(Object.keys(S2S_REFUSAL_STATUS).toSorted()).toEqual([...S2S_REFUSAL_CODES].toSorted());
        expect(Object.values(S2S_REFUSAL_STATUS).toSorted((a, b) => a - b)).toEqual([400, 403, 403, 403, 403, 403, 403, 409, 409, 409, 409, 409, 413, 422, 429, 503, 503]);
        expect(Object.values(S2S_REFUSAL_STATUS)).not.toContain(401);
        expect(S2S_REFUSAL_STATUS.rate).toBe(429);
        // A task refused in words (no such task, not allowed yet, the grant's hourly turns spent) is never retried.
        expect(S2S_REFUSAL_STATUS.task).toBe(409);
        expect(S2S_REFUSAL_STATUS.unready).toBe(503);
        // An s2s/1 envelope is retried, not dropped: its sender seals it again under s2s/2 once it updates (2026-12-02).
        expect(S2S_REFUSAL_STATUS.version).toBe(503);
        expect(S2S_REFUSAL_STATUS.unknown_kind).toBe(422);
        // A call's session gone, or a call replayed or held back: refused in words, never 401.
        expect(S2S_REFUSAL_STATUS.session).toBe(409);
        expect(S2S_REFUSAL_STATUS.replay).toBe(409);
    });
});

describe("calls", () => {
    it("give every method a grant, an input and an answer", () => {
        expect(Object.keys(S2S_CALLS).toSorted()).toEqual([...S2S_CALL_METHODS].toSorted());
        expect(S2S_CALLS[`operate.exec`].grant).toBe(`operate`);
        expect(S2S_CALLS[`records.bundle`].grant).toBe(`records`);
        expect(S2S_CALLS[`task.watch`].grant).toBe(`task`);
        // Whom a sandbox takes messages from is whom it hears writing.
        expect(S2S_CALLS[`chat.typing`].grant).toBe(`message`);
    });
});

describe("the contact need", () => {
    it("is a need subject and an ask like every other kind", () => {
        const subject = { kind: `contact` as const, address: `ops.acme.example`, action: `add` as const, grants: { report: true } };
        expect(NeedSubjectSchema.parse(subject)).toEqual({ ...subject, grants: { message: true, report: true, records: false, operate: false, wake: false } });
        expect(NeedAskSchema.parse({ kind: `contact`, action: `accept`, contactId: `c-1` })).toEqual({
            kind: `contact`,
            action: `accept`,
            contactId: `c-1`,
            grants: { message: true, report: false, records: false, operate: false, wake: false },
        });
    });
});

describe("the s2s routes", () => {
    it("are doors that check their own credential for another daemon or a player's ticket, and no control token reaches any", () => {
        const doors = s2sRoutes.filter(([, meta]) => `auth` in meta && meta.auth === `door`).map(([key]) => key);
        expect(doors.toSorted()).toEqual(
            [
                `GET /s2s/identity`,
                `GET /s2s/card`,
                `POST /s2s/inbox`,
                `POST /s2s/session`,
                `POST /s2s/call/{method}`,
                `POST /account/contact-bootstrap`,
                // A player sends no header, so its ticket is the credential: one file, for whoever the message is shown to.
                `GET /s2s/media/{ticket}`,
            ].toSorted(),
        );
        expect(s2sRoutes.filter(([, meta]) => !(`control` in meta) || meta.control !== `never`).map(([key]) => key)).toEqual([]);
    });

    it("keep the recovery key the owner's alone", () => {
        expect(reach(`POST /s2s/me/recovery`)).toEqual({ floor: `owner`, panel: false, control: `never` });
        expect(reach(`POST /s2s/me/recover`)).toEqual({ floor: `owner`, panel: false, control: `never` });
    });

    it("keep attestations the owner's or a maintainer's, and out of every agent's and panel's reach", () => {
        const attestations = s2sRoutes.filter(([key]) => key.includes(`attestations`));
        expect(attestations.map(([key]) => key).toSorted()).toEqual([
            `DELETE /s2s/me/attestations/{id}`,
            `GET /s2s/me/attestations`,
            `POST /s2s/attestations/issue`,
            `POST /s2s/me/attestations`,
            `POST /s2s/me/attestations/ask`,
        ]);
        expect(reach(`GET /s2s/me/attestations`)).toEqual({ floor: `maintainer`, control: `never` });
        for (const [, meta] of attestations.filter(([key]) => !key.startsWith(`GET `))) {
            expect(meta).toEqual({ panel: false, control: `never` });
        }
    });

    it("answer the paired call with the route of that name, never as a contact whose id is paired", () => {
        expect(servedRoute(RAW_ROUTE_LIST, SANDBOX_ROUTES, `POST`, `/s2s/contacts/paired`)?.name).toBe(`contacts.paired`);
        expect(servedRoute(RAW_ROUTE_LIST, SANDBOX_ROUTES, `POST`, `/s2s/contacts/c-1`)?.name).toBe(`contacts.change`);
    });

    it("answer JSON on every hand-written one but those of a message's file, which answer bytes", () => {
        expect(s2sRoutes.map(([key]) => key).filter((key) => key in RAW_ROUTES && !(key in RAW_JSON_ROUTES))).toEqual([
            `GET /s2s/messages/{id}/files/{name}`,
            `GET /s2s/messages/{id}/pictures/{name}`,
            `GET /s2s/media/{ticket}`,
        ]);
    });
});
