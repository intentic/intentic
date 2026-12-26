// The organisation policy is read only from a daemon that serves it. Released daemons up to 1.337.0 have no
// `org.policy`, and every hub open used to ask one anyway and show the error it came back as, which quoted the route.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { OrgPolicy, OrgPolicyState } from "@intentic/sandbox-contract/schemas/organisation";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { type MaybeRefOrGetter, ref, toValue } from "vue";

const asked: { enabled?: MaybeRefOrGetter<boolean> }[] = [];
const answer = ref<OrgPolicyState | undefined>(undefined);
jest.doMock(`../../useSandboxQuery`, () => ({
    useSandboxQuery: (options: { enabled?: MaybeRefOrGetter<boolean> }) => {
        asked.push(options);
        return { query: { data: answer } };
    },
}));
const presentedEmail = ref<string | undefined>(`piotr@gmina.test`);
jest.doMock(`../../../session/sandboxSession`, () => ({ useSandboxSession: () => ({ presentedEmail }) }));

const { setDaemonRoutes } = await import("../../useDaemonRoutes");
const { useOrgPolicy } = await import("../useOrgPolicy");

const enabled = (): boolean => toValue(asked.at(-1)?.enabled) !== false;
const bound = (policy: Partial<OrgPolicy>, rest: { admin?: boolean } = {}): OrgPolicyState => ({
    bound: true,
    receivedAt: `2026-10-16T00:00:00Z`,
    policy: { orgId: `org-1`, orgName: `Gmina`, version: 1, sections: {}, ...policy },
    ...rest,
});

beforeEach(() => {
    resetSandboxScope();
    answer.value = undefined;
});

it(`never asks a daemon whose hello leaves the route out, and reads it as unbound`, () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `org.policy`));
    const { policy, modeOf } = useOrgPolicy();
    expect(enabled()).toBe(false);
    expect(policy.value).toBeUndefined();
    expect(modeOf(`models`)).toBe(`open`);
});

it(`asks a daemon that serves it, and one that has not said what it serves`, () => {
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
    useOrgPolicy();
    expect(enabled()).toBe(true);
    resetSandboxScope();
    expect(enabled()).toBe(true);
});

// The privacy shield, guardrails and retention pages write the Agent section's routes (the shield's policy, the safety
// policy, settings), so the Agent lock holds them as it held them when they were parts of the Agent page.
it(`holds the pages that moved out of Agent with the Agent lock`, () => {
    answer.value = bound({ sections: { agent: `hidden` } });
    const { modeOf, hidden } = useOrgPolicy();
    for (const slug of [`agent`, `privacy-shield`, `guardrails`, `retention`]) {
        expect(modeOf(slug)).toBe(`hidden`);
        expect(hidden.value.has(slug)).toBe(true);
    }
    expect(modeOf(`activity`)).toBe(`open`);
    expect(modeOf(`data-protection`)).toBe(`open`);
});

it(`holds an admin of the organisation from nothing, and still says how everyone else is held`, () => {
    answer.value = bound({ sections: { agent: `hidden`, models: `locked` }, terminal: `admins` }, { admin: true });
    const { modeOf, heldFor, hidden, terminalsHeld } = useOrgPolicy();
    expect(modeOf(`models`)).toBe(`open`);
    expect(hidden.value.size).toBe(0);
    expect(terminalsHeld.value).toBe(false);
    expect(heldFor(`models`)).toBe(`locked`);
    answer.value = bound({ terminal: `admins` }, { admin: false });
    expect(terminalsHeld.value).toBe(true);
});

it(`finds the reader's own ask for a section, until it was allowed`, () => {
    const ask = { section: `models` as const, title: `Change models`, by: `Piotr@gmina.test`, at: `2026-12-26T10:00:00Z` };
    const others = { ...ask, id: `a0`, by: `ewa@gmina.test` };
    const card = { ...ask, id: `a1`, need: `need-1` };
    const { askOf, openUntil } = useOrgPolicy();
    answer.value = bound({ sections: { models: `locked` }, asks: [others, card] });
    expect(askOf(`models`)).toBeUndefined();
    answer.value = bound({ sections: { models: `locked` }, asks: [others, card, { ...ask, id: `a2` }] });
    expect(askOf(`models`)?.id).toBe(`a2`);
    answer.value = bound({ sections: { models: `locked` }, asks: [{ ...ask, id: `a2`, answer: `declined`, note: `Next year` }] });
    expect(askOf(`models`)?.note).toBe(`Next year`);
    // Allowed for an hour: open while it lasts, and once it closed the ask is spent, so the reader may ask again.
    const allowed = { ...ask, id: `a2`, answer: `hour` as const, until: `2026-12-26T11:00:00Z` };
    answer.value = bound({ sections: { models: `open` }, asks: [allowed], allowed: [{ section: `models`, until: allowed.until }] });
    expect(openUntil(`models`)).toBe(allowed.until);
    answer.value = bound({ sections: { models: `locked` }, asks: [allowed], allowed: [{ section: `models`, until: allowed.until }] });
    expect(openUntil(`models`)).toBeUndefined();
    expect(askOf(`models`)).toBeUndefined();
});
