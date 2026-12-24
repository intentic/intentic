import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick, onUpdated, ref } from "vue";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { adoptSandboxMode } from "../../app/useAudience";
import { resetSandboxClock } from "../../models/agent-status/sandboxClock";
import { providerAccounts } from "../../models/providers/providerAccounts";
import ChildRow from "./ChildRow.vue";

let app: App | undefined;
const child = (status: FleetAgent[`status`] = `landed`): FleetAgent => ({
    id: `child`,
    title: `inspect the timer`,
    status,
    provider: `codex`,
    harness: `native`,
    updatedAt: Date.now() - 26 * 60_000,
    startedAt: Date.now(),
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    startedBy: `agent:parent`,
});

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(60_000_000);
    resetSandboxClock();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    resetSandboxClock();
    adoptSandboxMode(undefined);
    jest.useRealTimers();
});

const mount = (initial: FleetAgent, updated = jest.fn()) => {
    const root = document.createElement(`div`);
    document.body.append(root);
    const agent = ref(initial);
    app = createApp({
        setup() {
            onUpdated(updated);
            return () => h(ChildRow, {
                child: agent.value,
                provider: `codex`,
                selected: false,
                needle: ``,
                matchCase: false,
                menus: false,
                onVnodeUpdated: updated,
            });
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(root);
    return { root, agent };
};

it(`names the model and the machine a subagent runs on, on a hands-off sandbox too`, () => {
    adoptSandboxMode(`hands-off`);
    const { root } = mount({ ...child(), provider: `claude`, model: `claude-opus-4-8`, runner: `rig` });
    expect(root.textContent).toContain(`Opus`);
    expect(root.textContent).toContain(`rig`);
});

it(`says why a query kept it, in place of what it runs on`, () => {
    const root = document.createElement(`div`);
    const props = { child: { ...child(), provider: `claude`, model: `claude-opus-4-8`, runner: `rig` } as FleetAgent, provider: `codex` as const, selected: false, needle: `timer`, matchCase: false, menus: false };
    app = createApp({ render: () => h(ChildRow, { ...props, found: { snippet: { text: `the timer drifts`, speaker: `agent`, messages: 2 } } }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(root);
    expect(root.querySelector(`[data-match]`)?.textContent).toBe(`Agent:the timer drifts+1 more`);
    expect(root.textContent).not.toContain(`Opus`);
    expect(root.textContent).not.toContain(`rig`);
});

it(`shows a review found by its own title under that title, its kind naming nothing the query asked for`, () => {
    const review = { ...child(), title: `Code review: Draft the release notes`, fresh: { of: `origin`, kind: `review`, at: 1 } } as FleetAgent;
    const titleOf = (found: object | undefined): string | null | undefined => {
        const root = document.createElement(`div`);
        app = createApp({ render: () => h(ChildRow, { child: review, provider: `claude`, selected: false, needle: `release`, matchCase: false, menus: false, found }) });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(root);
        const title = root.querySelector(`[data-select-title]`)?.textContent;
        app.unmount();
        app = undefined;
        return title;
    };
    expect([titleOf(undefined), titleOf({})]).toEqual([`Code review`, `Code review: Draft the release notes`]);
});

it(`advances a settled subagent's age without redrawing its row or parent`, async () => {
    const updated = jest.fn();
    const { root } = mount(child(), updated);
    expect(root.textContent).toContain(`26m`);

    await advanceTimersByTimeAsync(19 * 60_000);
    await nextTick();
    expect(root.textContent).toContain(`45m`);
    expect(updated).not.toHaveBeenCalled();
});

it(`switches from second-rate elapsed to minute-rate age when the subagent settles`, async () => {
    const { root, agent } = mount(child(`running`));
    expect(root.textContent).toContain(`0s`);
    expect(jest.getTimerCount()).toBe(1);

    await advanceTimersByTimeAsync(1_000);
    await nextTick();
    expect(root.textContent).toContain(`1s`);

    agent.value = { ...agent.value, status: `landed`, updatedAt: Date.now() };
    await nextTick();
    expect(root.textContent).toContain(`now`);
    expect(jest.getTimerCount()).toBe(1);

    // The minute clock ticks at the turn of the minute: the one after the age reaches a minute.
    await advanceTimersByTimeAsync(119_000);
    await nextTick();
    expect(root.textContent).toContain(`1m`);

    app?.unmount();
    app = undefined;
    expect(jest.getTimerCount()).toBe(0);
});

it(`says when a child held behind a spent allowance goes again, not how long ago it last moved`, async () => {
    const held: FleetAgent = {
        ...child(`error`),
        failureCode: `rate_limit`,
        failure: `The connected account is out of allowance, renews in about 5h.`,
        limitResetsAt: (Date.now() + 27 * 60_000) / 1_000,
        limitHeld: true,
        next: { kind: `rerun`, at: Date.now() + 27 * 60_000 },
    };
    const { root, agent } = mount(held);
    const goes = root.querySelector(`[data-goes]`);
    expect(goes?.textContent).toContain(`in 27m`);
    expect(root.textContent).not.toContain(`26m`);

    await advanceTimersByTimeAsync(10 * 60_000);
    await nextTick();
    expect(root.querySelector(`[data-goes]`)?.textContent).toContain(`in 17m`);

    // Once nothing carries it on, the row goes back to its glyph and its age.
    agent.value = { ...child(), updatedAt: Date.now() - 36 * 60_000 };
    await nextTick();
    expect(root.querySelector(`[data-goes]`)).toBeNull();
    expect(root.textContent).toContain(`36m`);
});

// The daemon names the account by its id, which a tray once drew whole ("moving to 90ec576e-…").
it(`names the account a held child moves to, and never its id`, async () => {
    const id = `90ec576e-323f-4e21-894d-c3237358dc85`;
    const none = providerAccounts.value;
    const { root } = mount({ ...child(`error`), failureCode: `rate_limit`, limitHeld: true, next: { kind: `rerun`, at: Date.now(), onto: id } });
    expect(root.querySelector(`[data-goes]`)?.textContent).toContain(`moving to another account`);
    expect(root.textContent).not.toContain(id);

    providerAccounts.value = { ...none, codex: [{ id, label: `Work`, connectedAt: 1 }] };
    await nextTick();
    expect(root.querySelector(`[data-goes]`)?.textContent).toContain(`moving to Work`);
    providerAccounts.value = none;
});
