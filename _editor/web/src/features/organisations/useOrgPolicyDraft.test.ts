import type { OrgDetail } from "@intentic/api-contract";
import { ref, nextTick } from "vue";
import { inSetup } from "../../testing/inSetup";
import { useOrgPolicyDraft } from "./useOrgPolicyDraft";

const detail = (policyVersion: number, policy: OrgDetail[`policy`] = { sections: {} }): OrgDetail => ({
    id: `office`, name: `Journey office`, role: `admin`, policyVersion, policy,
});
const stops: (() => void)[] = [];
const stage = (initial = detail(1)) => {
    const org = ref(initial);
    const { result: draft, stop } = inSetup(() => useOrgPolicyDraft(() => org.value));
    stops.push(stop);
    return { org, draft };
};
afterEach(() => stops.splice(0).forEach((stop) => stop()));

const RULE = { id: `rule-1`, kind: `block` as const, enabled: true, apps: { only: [`com.android.vending`] }, act: `stop` as const };
const FULL = {
    sections: { secrets: `hidden` as const },
    membersOnly: true,
    terminal: `admins` as const,
    profiles: [{ id: `clerk`, tools: { shell: false } }],
    ceiling: { aiAccounts: [`claude`] },
    phoneRules: [RULE],
    // No control on the page shows this one; every save still carries it.
    conversations: { mode: `private` as const, twoPerson: true },
};

it(`follows every rule of a newer policy, and their removal, while the controls are clean`, async () => {
    const { org, draft } = stage();
    for (const [version, policy] of [[2, FULL], [3, { sections: {} }]] as const) {
        org.value = detail(version, policy);
        await nextTick();
        expect(draft.rules.value).toEqual(policy);
        expect(draft.expectedVersion.value).toBe(version);
        expect(draft.dirty.value).toBe(false);
    }
});

// A member or sandbox change answers with a newer edition: paired with the old controls it would pass the platform's
// conflict check and undo another admin's policy.
it.each<[string, (draft: ReturnType<typeof useOrgPolicyDraft>) => void, ReturnType<typeof useOrgPolicyDraft>[`rules`][`value`]]>([
    [`section`, (draft) => (draft.draft.value.find((row) => row.section === `secrets`)!.mode = `locked`), { ...FULL, sections: { secrets: `locked` } }],
    [`members only`, (draft) => (draft.membersOnly.value = false), { ...FULL, membersOnly: undefined }],
    [`terminals`, (draft) => (draft.terminal.value = `full-access`), { ...FULL, terminal: undefined }],
    [`preset`, (draft) => (draft.pins.value[0]!.pinned = true), { ...FULL, preset: [expect.any(String) as never] }],
    [`nested access`, (draft) => (draft.profiles.value![0]!.label = `Office clerk`), { ...FULL, profiles: [{ id: `clerk`, label: `Office clerk`, tools: { shell: false } }] }],
    [`ceiling`, (draft) => (draft.ceiling.value = undefined), { ...FULL, ceiling: undefined }],
    [`phone rules`, (draft) => (draft.phoneRules.value = []), { ...FULL, phoneRules: undefined }],
])(`keeps an unsaved %s edit tied to the edition it was made on`, async (_control, edit, rules) => {
    const initial = detail(1, FULL);
    const before = structuredClone(initial);
    const { org, draft } = stage(initial);
    edit(draft);
    org.value = detail(2);
    await nextTick();
    expect(draft.rules.value).toEqual(rules);
    expect(draft.expectedVersion.value).toBe(1);
    expect(draft.dirty.value).toBe(true);
    expect(initial).toEqual(before);

    draft.accept(detail(3, draft.rules.value));
    expect(draft.dirty.value).toBe(false);
    expect(draft.expectedVersion.value).toBe(3);
});
