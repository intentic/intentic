// An admin's change outlives the panel it was pressed on: picking another organisation (the panel is keyed by the one
// it shows) or leaving Settings mid-way still lands the answer where the console reads it, asks the list again for its
// counts, and says a refusal wherever the reader is.
import type { OrgDetail } from "@intentic/api-contract";
import { effectScope } from "vue";
import { ACCOUNT_ORGS, ORG_DETAIL, ORG_LIST } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { useNotifications } from "../../workbench/notifications/notifications";
import { forgetOperations, useOperations } from "../../workbench/operations/operations";
import { changeOrg, orgScope, orgToShow } from "./orgConsole";

const detail = (members: number): OrgDetail => ({
    id: `a`,
    name: `Office A`,
    role: `admin`,
    policy: { sections: {} },
    policyVersion: 1,
    members: Array.from({ length: members }, (_, index) => ({ email: `p${index}@office.example`, role: `member` as const, addedAt: `2026-12-01T00:00:00Z` })),
    sandboxes: [],
});

// The panel on screen for organisation A: watching its changes, as OrgDetailPanel.vue does, for as long as it is mounted.
const panel = () => {
    const scope = effectScope(true);
    const changes = scope.run(() => useOperations<OrgDetail | null>(orgScope(`a`)));
    if (changes === undefined) {
        throw new Error(`no panel`);
    }
    return { changes, close: () => scope.stop() };
};

beforeEach(() => {
    queryClient.setQueryData(ORG_LIST.every, { orgs: [{ id: `a`, name: `Office A`, role: `admin`, sandboxCount: 0 }], canCreate: false });
    queryClient.setQueryData(ACCOUNT_ORGS.every, []);
});

afterEach(() => {
    queryClient.clear();
    forgetOperations();
    useNotifications().dismissReceipt();
});

it(`lands a member added on a panel closed mid-way where the console reads the organisation, and asks the list again`, async () => {
    const onA = panel();
    const answer = Promise.withResolvers<OrgDetail>();
    const change = changeOrg(`a`, `member/add`, { what: `Adding`, failed: `Couldn't add that person`, call: () => answer.promise });
    expect(onA.changes.busy.value).toBe(true);
    // Organisation B picked: A's panel goes. Picking A again finds the change still going.
    onA.close();
    const again = panel();
    expect(again.changes.busy.value).toBe(true);
    again.close();

    answer.resolve(detail(2));
    expect(await change).toEqual(detail(2));
    expect(queryClient.getQueryData([...ORG_DETAIL.every, `a`])).toEqual(detail(2));
    expect(queryClient.getQueryState(ORG_LIST.every)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(ACCOUNT_ORGS.every)?.isInvalidated).toBe(true);
    // It ended in the panel's absence and went well: nothing to say over the page the reader is on.
    expect(useNotifications().receipt.value).toBeUndefined();
});

it(`says a refusal that came after its panel closed, rather than losing it`, async () => {
    const onA = panel();
    const answer = Promise.withResolvers<OrgDetail>();
    const change = changeOrg(`a`, `policy`, { what: `Saving`, failed: `Couldn't save the policy`, call: () => answer.promise });
    onA.close();
    answer.reject(new Error(`CONFLICT: another admin saved first`));
    expect(await change).toBeUndefined();
    expect(useNotifications().receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't save the policy` });
    expect(queryClient.getQueryState(ORG_LIST.every)?.isInvalidated).toBe(false);
});

it(`shows a refusal on the panel that is still there, and one change at a time`, async () => {
    const onA = panel();
    const answer = Promise.withResolvers<OrgDetail>();
    const change = changeOrg(`a`, `policy`, { what: `Saving`, failed: `Couldn't save the policy`, call: () => answer.promise });
    expect(await changeOrg(`a`, `policy`, { what: `Saving`, failed: `Couldn't save the policy`, call: async () => detail(5) })).toBeUndefined();
    answer.reject(new Error(`CONFLICT`));
    await change;
    expect(onA.changes.all.value.at(-1)?.failure?.title).toBe(`Couldn't save the policy`);
    expect(useNotifications().receipt.value).toBeUndefined();
    onA.close();
});

it(`opens what the admins' mail is about without a press, and keeps it open once it is answered`, () => {
    const org = (id: string, waiting?: number) => ({ id, name: id, role: `admin` as const, sandboxCount: 1, ...(waiting === undefined ? {} : { waiting }) });
    const [a, b] = [org(`a`, 0), org(`b`, 2)];
    expect(orgToShow([a, b], undefined, undefined)).toBe(`b`);
    expect(orgToShow([a, org(`b`, 0)], undefined, `b`)).toBe(`b`);
    expect(orgToShow([a, b], `a`, `b`)).toBe(`a`);
    // One left since, and nothing that asks for the reader: their only one opens, and of several none does.
    expect(orgToShow([a], `left`, undefined)).toBe(`a`);
    expect(orgToShow([a, org(`c`)], `left`, undefined)).toBeUndefined();
    expect(orgToShow([], undefined, undefined)).toBeUndefined();
});
