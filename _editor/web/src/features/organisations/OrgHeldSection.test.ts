// A hub page as its organisation holds it: read-only with the way to ask, the answer to the ask where it was made, and
// open to an admin, who is told it is held from everyone else.
import "@intentic/testing/dom";
import type { OrgAsk, OrgPolicy, OrgPolicyState } from "@intentic/sandbox-contract/schemas/organisation";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

const answer = ref<OrgPolicyState | undefined>(undefined);
jest.doMock(`../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: answer, isError: ref(false) } }) }));
jest.doMock(`../../client/session/sandboxSession`, () => ({ useSandboxSession: () => ({ presentedEmail: ref(`piotr@gmina.test`) }) }));
const ask = jest.fn(async (_input: unknown): Promise<OrgPolicyState> => ({ bound: false }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: { org: { ask } } }));

const { setDaemonRoutes } = await import("../../client/sandbox/useDaemonRoutes");
const { default: OrgHeldSection } = await import("./OrgHeldSection.vue");

const bound = (policy: Partial<OrgPolicy>, admin = false): OrgPolicyState => ({
    bound: true,
    receivedAt: `2026-12-26T10:00:00Z`,
    policy: { orgId: `org-1`, orgName: `Gmina`, version: 1, sections: { models: `locked` }, ...policy },
    admin,
});
const mine = (over: Partial<OrgAsk>): OrgAsk => ({ id: `a1`, section: `models`, title: `Change models`, by: `piotr@gmina.test`, at: `2026-12-26T10:00:00Z`, ...over });

const mountHere = mounting();
let mountedOnce = 0;
const Page = defineComponent({
    setup: () => {
        mountedOnce++;
        return () => h(`input`, { id: `page` });
    },
});
const show = (): void => void mountHere(defineComponent({ render: () => h(OrgHeldSection, { slug: `models` }, { default: () => h(Page) }) }), {}, { plugins: [installI18n] });
const words = (): string => document.body.textContent ?? ``;
const held = (): boolean => document.querySelector<HTMLInputElement>(`#page`)!.matches(`:disabled`);
const button = (label: string): HTMLButtonElement => [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent.trim() === label)!;

beforeEach(() => {
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
    mountedOnce = 0;
    ask.mockClear();
});

it(`shows a personal sandbox's page as it is`, () => {
    answer.value = { bound: false };
    show();
    expect(words()).toBe(``);
    expect(held()).toBe(false);
});

it(`asks from the page, says it waits, and opens the same page when they agree`, async () => {
    answer.value = bound({});
    show();
    expect(held()).toBe(true);
    button(`Ask to change this`).click();
    await waitFor(() => expect(document.querySelector(`form input`)).not.toBeNull());
    const why = document.querySelector<HTMLInputElement>(`form input`)!;
    why.value = `translations`;
    why.dispatchEvent(new Event(`input`));
    why.form!.requestSubmit();
    await waitFor(() => expect(ask.mock.calls).toEqual([[{ section: `models`, why: `translations` }]]));

    answer.value = bound({ asks: [mine({})] });
    await nextTick();
    expect(words()).toContain(`Gmina was asked`);
    expect(held()).toBe(true);

    answer.value = bound({ sections: { models: `open` }, allowed: [{ section: `models`, until: `2099-12-26T11:00:00Z` }], asks: [mine({ answer: `hour` })] });
    await nextTick();
    expect(words()).toContain(`Gmina opened this until`);
    expect(held()).toBe(false);
    // The page is the one that was read all along, whatever was typed in it.
    expect(mountedOnce).toBe(1);
});

it(`says a no in the admin's words, and lets the reader ask again`, () => {
    answer.value = bound({ asks: [mine({ answer: `declined`, note: `Next year` })] });
    show();
    expect(words()).toContain(`Gmina said no: “Next year”`);
    expect(button(`Ask again`).disabled).toBe(false);
});

it(`is open to an admin, who reads that it is held from everyone else`, () => {
    answer.value = bound({}, true);
    show();
    expect(held()).toBe(false);
    expect(words()).toContain(`Read-only for everyone here except Gmina's admins.`);
});

it(`offers no asking where the sandbox is too old to take it`, () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `org.ask`));
    answer.value = bound({});
    show();
    expect(held()).toBe(true);
    expect(document.querySelectorAll(`button`)).toHaveLength(0);
});
