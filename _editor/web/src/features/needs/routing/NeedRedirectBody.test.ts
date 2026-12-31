// A message that reached the wrong sandbox: its sender can have one assistant sort that out from now on, once.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import type { RedirectNeed } from "@intentic/sandbox-contract/schemas/needs";
import { installI18n } from "@intentic/ui/i18n";
import { ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { mounting } from "../../../testing/mounting";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const ME = `ada@acme.dev`;
const sandboxes = ref<SandboxSummary[]>([]);
const activeSandboxId = ref(`shop`);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, activeSandboxId }) }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: ME }) }) }));
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer: { mutateAsync: jest.fn() } }) }));
jest.doMock(`../../../models/fleet/agentActions`, () => ({ startAgent: jest.fn() }));
const { assistantLivesIn, assistantUnsaid, leaveAssistantUnsaid } = await import(`../../../models/home/assistantSandbox`);
const { default: NeedRedirectBody } = await import(`./NeedRedirectBody.vue`);

const up = (id: string, over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id, name: id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z`, ...over });
const mount = mounting();
const draw = (person = ME) => {
    const subject: RedirectNeed = { kind: `redirect`, target: `docs`, targetName: `docs`, person, words: `Fix the install page` };
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const need = { id: `n`, conversationId: `c`, title: `Send it on`, subject, status: `open`, createdAt: 1, updatedAt: 1 };
    const el = mount(NeedRedirectBody, { need, subject }, { plugins: [(app) => installI18n(app), (app) => app.use(router)] });
    return { link: () => el.querySelector<HTMLElement>(`[data-redirect-assistant]`), at: () => router.currentRoute.value.path };
};

beforeEach(() => {
    sandboxes.value = [up(`shop`), up(`docs`)];
    activeSandboxId.value = `shop`;
    leaveAssistantUnsaid();
});

it(`brings the question back for somebody who said Not now, in Home`, async () => {
    const { link, at } = draw();
    link()?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect([assistantUnsaid.value, at()]).toEqual([true, `/home/shop`]);
});

it(`asks it in a sandbox of their own, when the message was written in another's`, async () => {
    sandboxes.value = [up(`team`, { tier: `writer` }), up(`docs`), up(`lab`)];
    activeSandboxId.value = `team`;
    const { link, at } = draw();
    link()?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(at()).toBe(`/home/docs`);
});

it(`is not offered to who has one already, who has one sandbox, or who only reads the card`, () => {
    assistantLivesIn(`docs`);
    expect(draw().link()).toBeNull();
    leaveAssistantUnsaid();
    expect(draw(`tom@acme.dev`).link()).toBeNull();
    sandboxes.value = [up(`shop`)];
    expect(draw().link()).toBeNull();
});
