import { type S2sContact, S2sGrantsSchema, type S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { contactsToSendTo, named, sandboxesToSendTo } from "./sendPlaces";

// Where "Send to…" can take a file, and in what order.

const contact = (id: string, extra: Partial<S2sContact> = {}): S2sContact => ({
    id,
    address: `${id}.example.com`,
    name: id,
    host: `${id}.example.com`,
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
const spoken = (with_: string, at: number): S2sThreadSummary =>
    unstubbed<S2sThreadSummary>(`thread`, { contact: with_, last: unstubbed<S2sThreadSummary[`last`]>(`last`, { at }) });

it(`offers the person's other sandboxes that have an address and take their files, the last opened first`, () => {
    const at = (id: string, over = {}) => sandboxSummary({ id, daemonUrl: `https://${id}.example.com`, ...over });
    const rows = [
        at(`here`),
        at(`quiet`, { lastSeenAt: `2026-12-01T00:00:00Z` }),
        at(`busy`, { lastSeenAt: `2026-12-27T00:00:00Z` }),
        at(`recent`),
        at(`read-only`, { tier: `viewer` }),
        sandboxSummary({ id: `never-ran` }),
    ];
    expect(sandboxesToSendTo(rows, `here`, [`recent`]).map(({ id }) => id)).toEqual([`recent`, `busy`, `quiet`]);
});

it(`offers the contacts a message can go to, the last spoken with first, and leaves out one that is a sandbox of the person's own`, () => {
    const contacts = [contact(`old`), contact(`laptop`), contact(`asked`, { state: `pending-out` }), contact(`desk`, { createdAt: 5 })];
    const own = [{ daemonUrl: `https://laptop.example.com` }];
    expect(contactsToSendTo(contacts, [spoken(`old`, 9)], own).map(({ id }) => id)).toEqual([`old`, `desk`]);
});

it(`narrows to the names that hold what was typed`, () => {
    const rows = [{ name: `Research desk` }, { name: `ada-laptop` }];
    expect(named(rows, ` DESK `)).toEqual([{ name: `Research desk` }]);
    expect(named(rows, ` `)).toEqual(rows);
});
