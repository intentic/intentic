import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { InboundLinkSummary } from "@intentic/sandbox-contract/schemas/links";
import { grantsOfTerms, isOlderKey, olderSandboxes, olderWaiting, termsUpdateOf } from "./olderSandboxes";

// The older sandboxes listed with the contacts: each link card, read off the status its handler last saw over there, and
// each link into this sandbox still in use, its terms drawn and written as a contact's grants.

const card = (id: string, status: CapabilitySummary[`status`], config: CapabilitySummary[`config`] = {}): CapabilitySummary => ({
    id,
    kind: `link`,
    status,
    config: { url: `https://sandbox-${id}.sbx.test`, hasToken: true, ...config },
    secrets: [`token`],
});

const inbound = (id: string, label: string, extra: Partial<InboundLinkSummary> = {}): InboundLinkSummary => ({
    id,
    label,
    terms: { approve: true, turnsPerHour: 20, tasks: true, records: false, operate: false },
    createdAt: 1,
    conversations: 0,
    requests: [],
    ...extra,
});

describe(`olderSandboxes`, () => {
    it(`names each card by the sandbox's own name, and tells answering, revoked and quiet apart`, () => {
        const listed = olderSandboxes(
            [
                card(`ops`, { state: `active`, detail: `ops: Its tasks wear the role "On call".` }, { name: `Ops box` }),
                card(`dev`, { state: `error`, code: `token`, detail: `revoked there` }),
                card(`lab`, { state: `pending`, detail: `the other sandbox did not answer` }),
                { id: `rog`, kind: `device`, status: { state: `active` }, config: {}, secrets: [] },
            ],
            [],
        );
        expect(listed.map((older) => (older.kind === `card` ? [older.key, older.name, older.state, older.detail] : []))).toEqual([
            [`card:dev`, `dev`, `revoked`, `revoked there`],
            [`card:lab`, `lab`, `quiet`, `the other sandbox did not answer`],
            [`card:ops`, `Ops box`, `online`, `ops: Its tasks wear the role "On call".`],
        ]);
    });

    it(`lists a link into this sandbox until it became a contact, and counts what waits on it`, () => {
        const waiting = inbound(`lnk_a`, `support`, { requests: [{ id: `r1`, conversationId: `c1`, task: `Draft it`, askedAt: 1 }] });
        const listed = olderSandboxes([], [waiting, inbound(`lnk_b`, `old`, { upgraded: { contact: `ct_1`, at: 2 } })]);
        expect(listed.map((older) => older.key)).toEqual([`link:lnk_a`]);
        expect(listed.map(olderWaiting)).toEqual([1]);
        expect([isOlderKey(`link:lnk_a`), isOlderKey(`card:ops`), isOlderKey(`ct_1`)]).toEqual([true, true, false]);
    });
});

describe(`a link's terms as grants`, () => {
    it(`reads its task terms as the task grant, and nothing a link cannot carry`, () => {
        expect(grantsOfTerms({ actsAs: `on-call`, runAs: `bot`, approve: false, turnsPerHour: 5, tasks: true, records: true, operate: false })).toEqual({
            message: false,
            report: false,
            records: true,
            operate: false,
            wake: false,
            task: { actsAs: `on-call`, runAs: `bot`, approve: false, turnsPerHour: 5 },
        });
        expect(grantsOfTerms({ approve: true, turnsPerHour: 20, tasks: false, records: false, operate: true }).task).toBeUndefined();
    });

    it(`writes a changed grant back as terms, taking off a role or service the task grant no longer names`, () => {
        expect(termsUpdateOf({ task: null })).toEqual({ tasks: false });
        expect(termsUpdateOf({ task: { approve: true, turnsPerHour: 7 } })).toEqual({ tasks: true, actsAs: null, runAs: null, approve: true, turnsPerHour: 7 });
        expect(termsUpdateOf({ task: { actsAs: `ops`, approve: false, turnsPerHour: 3 } })).toEqual({
            tasks: true,
            actsAs: `ops`,
            runAs: null,
            approve: false,
            turnsPerHour: 3,
        });
        expect(termsUpdateOf({ records: true, operate: false })).toEqual({ records: true, operate: false });
    });
});
