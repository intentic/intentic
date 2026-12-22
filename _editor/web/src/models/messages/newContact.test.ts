import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { contactAt, ownSandboxRows, ownToMeet, typedAddress } from "./newContact";

// The Add contact pane's one field: a sandbox of the reader's own found by name, or someone else's address typed whole.

const contact = (id: string, address: string, extra: Partial<S2sContact> = {}): S2sContact => ({
    id,
    address,
    name: id,
    host: address,
    domains: [],
    fingerprint: `isk1:${`abcd`.repeat(13)}`,
    scope: { kind: `sandbox` },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
});

describe(`typedAddress`, () => {
    it(`reads a host, a pasted address bar and an own domain in the spelling a contact is filed under`, () => {
        expect(typedAddress(`research-7f2.intentic.app`)).toBe(`research-7f2.intentic.app`);
        expect(typedAddress(`  https://Research-7F2.intentic.app/agents?x=1 `)).toBe(`research-7f2.intentic.app`);
        expect(typedAddress(`ops.northwind.example.`)).toBe(`ops.northwind.example`);
        expect(typedAddress(`box.local.test:8443`)).toBe(`box.local.test:8443`);
    });

    it(`is no address while a name is being typed, or anything that is not a host`, () => {
        expect(typedAddress(``)).toBeUndefined();
        expect(typedAddress(`scratch`)).toBeUndefined();
        expect(typedAddress(`api staging`)).toBeUndefined();
        expect(typedAddress(`ada@acme.dev`)).toBeUndefined();
        expect(typedAddress(`research-7f2.`)).toBeUndefined();
    });
});

describe(`contactAt`, () => {
    it(`finds a contact by the address it was added at, its current host or a domain it published`, () => {
        const moved = contact(`moved`, `old.example.com`, { host: `new.example.com`, domains: [`moved.example.org`] });
        expect(contactAt([moved], `old.example.com`)?.id).toBe(`moved`);
        expect(contactAt([moved], `new.example.com`)?.id).toBe(`moved`);
        expect(contactAt([moved], `moved.example.org`)?.id).toBe(`moved`);
        expect(contactAt([moved], `other.example.com`)).toBeUndefined();
    });
});

describe(`ownSandboxRows`, () => {
    const sandboxes = [
        { name: `ada-laptop`, daemonUrl: `https://laptop.demo.invalid` },
        { name: `scratch`, daemonUrl: `https://scratch.demo.invalid` },
        { name: `api-staging`, daemonUrl: `https://api-staging.demo.invalid` },
    ];
    const contacts = [contact(`ada-laptop`, `laptop.demo.invalid`)];

    it(`lists the ones a press is for first, and says which already are a contact`, () => {
        const rows = ownSandboxRows(sandboxes, contacts, ``);
        expect(rows.map((row) => row.sandbox.name)).toEqual([`scratch`, `api-staging`, `ada-laptop`]);
        expect(rows.map((row) => row.contact?.id)).toEqual([undefined, undefined, `ada-laptop`]);
    });

    it(`keeps the ones whose name or address holds what is typed`, () => {
        expect(ownSandboxRows(sandboxes, contacts, `STAG`).map((row) => row.sandbox.name)).toEqual([`api-staging`]);
        expect(ownSandboxRows(sandboxes, contacts, `https://scratch.demo.invalid/`).map((row) => row.sandbox.name)).toEqual([`scratch`]);
        expect(ownSandboxRows(sandboxes, contacts, `nothing-like-it`)).toEqual([]);
    });
});

describe(`ownToMeet`, () => {
    it(`leaves out every contact, a blocked one too, and leads with the last heard from`, () => {
        const box = (name: string, lastSeenAt: string | null) => ({ name, daemonUrl: `https://${name}.demo.invalid`, lastSeenAt });
        const sandboxes = [box(`never`, null), box(`old`, `2026-11-02T08:00:00.000Z`), box(`known`, `2026-12-21T08:00:00.000Z`), box(`blocked`, `2026-12-21T08:00:00.000Z`), box(`new`, `2026-12-20T08:00:00.000Z`)];
        const contacts = [contact(`known`, `known.demo.invalid`), contact(`blocked`, `blocked.demo.invalid`, { state: `blocked` })];
        expect(ownToMeet(sandboxes, contacts).map((sandbox) => sandbox.name)).toEqual([`new`, `old`, `never`]);
    });
});
