// The question where a person's assistant lives, as it is answered: one press on what is suggested, another place behind
// Change, one made for it, and Not now. What the yes connects is assistantJoining.test.ts.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { installI18n } from "@intentic/ui/i18n";
import { nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { AssistantHome } from "../../../../models/home/assistantHomes";
import { mounting } from "../../../../testing/mounting";
import { sandboxSummary } from "../../../../testing/sandboxSummary";
import { shownText } from "../../../../testing/shownText";

const sandboxes = ref<SandboxSummary[]>([]);
const activeSandboxId = ref(`shop`);
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, activeSandboxId }) }));
jest.doMock(`../../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `ada@acme.dev` }) }) }));
jest.doMock(`../../../../app/environments/presence/ownSandbox`, () => ({ useOwnSandbox: () => ref(undefined) }));
const found = ref<Record<string, Partial<AssistantHome>>>({});
const homes = await import(`../../../../models/home/assistantHomes`);
jest.doMock(`../../../../models/home/assistantHomes`, () => ({
    ...homes,
    assistantHomes: async (rows: readonly SandboxSummary[]) =>
        rows.map((sandbox): AssistantHome => ({ sandbox, not: undefined, projects: [], directs: 0, ...found.value[sandbox.id] })),
}));
jest.doMock(`../../../../models/home/assistantJoining`, () => ({ isJoining: () => false }));
const makeOne = jest.fn();
const addSandbox = await import(`../../../../models/sandbox/addSandbox`);
jest.doMock(`../../../../models/sandbox/addSandbox`, () => ({ ...addSandbox, useRequestAddSandbox: (madeFor: string) => () => makeOne(madeFor) }));

const { assistantLivesIn, assistantSandbox, assistantUnsaid, askWhereAssistantLives, leaveAssistantUnsaid } = await import(`../../../../models/home/assistantSandbox`);
const { homesLeft, homeIsLeft, joinNoMore, joinsWaiting } = await import(`../../../../models/home/assistantJoins`);
const { askToMoveAssistant, assistantAnswer } = await import(`../../../../models/home/assistantQuestion`);
const { default: AssistantOffer } = await import(`./AssistantOffer.vue`);

const up = (id: string, name = id): SandboxSummary => sandboxSummary({ id, name, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z` });
const mount = mounting();
const settled = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};
const draw = async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const el = mount(AssistantOffer, {}, { plugins: [(app) => installI18n(app), (app) => app.use(router)] });
    await settled();
    const press = async (selector: string): Promise<void> => {
        el.querySelector<HTMLElement>(selector)?.click();
        await settled();
    };
    return { el, press, at: () => router.currentRoute.value.path };
};

beforeEach(() => {
    sandboxes.value = [up(`shop`), up(`lab`)];
    activeSandboxId.value = `shop`;
    found.value = { shop: { projects: [`web`] }, lab: { projects: [`prices`] } };
    joinsWaiting().forEach(joinNoMore);
    homesLeft().forEach(homeIsLeft);
    leaveAssistantUnsaid();
    askWhereAssistantLives();
    assistantAnswer(false);
    makeOne.mockClear();
});

it(`suggests a sandbox made for it where each has a project, and makes that on the press`, async () => {
    const { el, press } = await draw();
    expect(shownText(el)).toContain(`Ask for both in one place?`);
    expect(shownText(el)).toContain(`It lives in Personal, a new sandbox`);
    await press(`[data-assistant-yes]`);
    expect(makeOne.mock.calls).toEqual([[`assistant`]]);
    // it lives there once that is made: closing the dialog leaves the question where it was
    expect([assistantUnsaid.value, el.querySelector(`[data-assistant-offer]`) === null]).toEqual([true, false]);
});

it(`takes one yes for the place it suggests, goes there, and says what it works in`, async () => {
    sandboxes.value = [up(`shop`), up(`lab`), up(`mine`, `Personal`)];
    const { el, press, at } = await draw();
    expect(shownText(el)).toContain(`It lives in Personal`);
    await press(`[data-assistant-yes]`);
    expect([assistantSandbox.value?.id, joinsWaiting(), at()]).toEqual([`mine`, [`shop`, `lab`], `/home/mine`]);
    // said in the sandbox it lives in now, whose Home the reader is on their way to
    activeSandboxId.value = `mine`;
    await settled();
    const works = [...el.querySelectorAll(`[data-assistant-works]`)];
    expect(works.map((row) => [row.getAttribute(`data-assistant-works`), shownText(row as HTMLElement).includes(`When it is next on`)])).toEqual([
        [`waits`, true],
        [`waits`, true],
    ]);
});

it(`has the other places behind Change, and none that others work in`, async () => {
    found.value = { shop: { projects: [`web`], not: `shared` }, lab: { projects: [`prices`] } };
    const { el, press } = await draw();
    expect(el.querySelectorAll(`[role=radio], input[type=radio]`).length).toBe(0);
    await press(`[data-assistant-change]`);
    const rows = [...el.querySelectorAll<HTMLElement>(`[role=radio], input[type=radio]`)];
    expect(rows.length).toBe(3);
    const off = rows.filter((row) => row.getAttribute(`aria-disabled`) === `true` || (row as HTMLInputElement).disabled);
    expect(off.length).toBe(1);
    rows[1]?.click();
    await settled();
    await press(`[data-assistant-yes]`);
    expect([assistantSandbox.value?.id, joinsWaiting()]).toEqual([`lab`, [`shop`]]);
});

it(`is put away by Not now, and stays away`, async () => {
    const { el, press } = await draw();
    await press(`[data-assistant-not-now]`);
    expect([el.querySelector(`section`), assistantUnsaid.value, joinsWaiting()]).toEqual([null, false, []]);
});

it(`moves it: the one it lives in is not offered, and Cancel leaves it there`, async () => {
    assistantLivesIn(`shop`);
    askToMoveAssistant();
    const { el, press } = await draw();
    expect(shownText(el)).toContain(`Where should your assistant live?`);
    // lab, and one made for it
    expect(el.querySelectorAll(`[role=radio], input[type=radio]`).length).toBe(2);
    await press(`[data-assistant-not-now]`);
    expect([el.querySelector(`section`), assistantSandbox.value?.id]).toEqual([null, `shop`]);
});
