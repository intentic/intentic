import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";

/** Whose routes the stubbed contacts are, unless a suite says otherwise. */
export const CONTACT_PERSON = `ada@acme.dev`;

/** What a sandbox lets the one directing it do. */
export const DIRECTED = S2sGrantsSchema.parse({ task: { approve: false, turnsPerHour: 120, control: true }, files: { folders: [`docs`], write: false } });

/** A contact as the daemon lists it: one the person paired as themselves, which lets neither side do anything yet. */
export const contactStub = (address: string, more: Partial<S2sContact> = {}): S2sContact => ({
    id: address,
    address,
    name: address,
    host: address,
    domains: [],
    fingerprint: `isk1:${`a`.repeat(52)}`,
    scope: { kind: `person`, person: CONTACT_PERSON },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `paired`,
    createdAt: 1,
    updatedAt: 1,
    ...more,
});
