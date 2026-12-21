import "@intentic/testing/dom";
import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick, shallowRef } from "vue";

const roster = { jobs: undefined as AgentJob[] | undefined, watches: undefined as AgentWatch[] | undefined };
// The runner the conversation runs on, absent for one that runs here.
let runner: string | undefined;
const pane = { streaming: shallowRef(false) };
// What a stop answers: whether anything stopped, and why not (useAgents-actions.ts StopOutcome).
type Outcome = { stopped: boolean; stopReason?: string };
const stopJob = jest.fn((_id: string, _jobId: string): Promise<Outcome> => Promise.resolve({ stopped: true }));
const stopWatching = jest.fn((_id: string, _watchId?: string): Promise<Outcome> => Promise.resolve({ stopped: true }));
const previewed = jest.fn((_router: unknown, _target?: string) => undefined);
const watched = jest.fn((_session: string) => undefined);
const forwarded = jest.fn(async (on: string, port: number, _detail?: string) => ({ id: `port:${on}:${port}` }));

jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => ({ jobs: roster.jobs, watches: roster.watches, runner }), stopJob, stopWatching }),
}));
jest.doMock("../../../../models/conversations/panel/useChat-view", () => ({ usePaneView: () => ({ conversation: shallowRef({ conversationId: `agent-1` }), streaming: pane.streaming }) }));
jest.doMock("../../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ reachable: shallowRef(true) }) }));
jest.doMock("../../../../models/conversations/tools/chatToolSurface", () => ({ useChatSurface: () => ({ watchTerminal: watched }) }));
jest.doMock("../../../../workbench/browsers/browsersSurface", () => ({ openPreviewBeside: previewed }));
jest.doMock("vue-router", () => ({ useRouter: () => ({}) }));
jest.doMock("../../../../models/preview/runnerPreviews", () => ({ previewRunnerPort: forwarded }));

const { default: ChatLeftRunning } = await import("./ChatLeftRunning.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

let app: App | undefined;

const mount = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatLeftRunning) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const NOW = 10_000_000;
const job = (over: Partial<AgentJob>): AgentJob => ({ id: `job`, label: `Build`, session: `agent-1`, startedAt: NOW - 65_000, ...over });
const watch = (over: Partial<AgentWatch>): AgentWatch => ({ id: `watch-1`, note: `CI on the pushed branch`, intervalSeconds: 60, deadlineAt: NOW + 3_600_000, ...over });

// A press's async work, through the operation that holds it, to the render it ends in.
const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
    }
    await nextTick();
};

const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`button`)];
const labelled = (element: HTMLElement, text: string): HTMLButtonElement | undefined => buttons(element).find((button) => button.textContent?.trim() === text);

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    roster.jobs = undefined;
    roster.watches = undefined;
    runner = undefined;
    pane.streaming.value = false;
    for (const mock of [stopJob, stopWatching, previewed, watched, forwarded]) {
        mock.mockClear();
    }
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    forgetOperations();
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

describe(`ChatLeftRunning`, () => {
    it(`says nothing for a chat with nothing left going, ended jobs included`, () => {
        roster.jobs = [job({ endedAt: NOW - 1_000, exitCode: 0 })];
        expect(mount().querySelector(`.chat-left-running`)).toBeNull();
    });

    it(`stays out of a streaming turn's way, whose own status line speaks for it`, () => {
        roster.jobs = [job({})];
        pane.streaming.value = true;
        expect(mount().querySelector(`.chat-left-running`)).toBeNull();
    });

    it(`says a finished turn's chat still wakes by itself, and on which job's exit`, () => {
        roster.jobs = [job({ id: `e2e`, label: `Run the web e2e suite`, watch: `watch-e2e` })];
        roster.watches = [watch({ id: `watch-e2e`, note: `Background job "Run the web e2e suite"`, deadlineAt: NOW + 5 * 3_600_000 })];
        const text = mount().querySelector(`.chat-left-running`)?.textContent ?? ``;
        expect(text).toContain(`Still running after the turn`);
        expect(text).toContain(`This chat wakes by itself when these finish.`);
        expect(text).toContain(`Run the web e2e suite`);
        expect(text).toContain(`Wakes this chat when it exits · 1m 5s, gives up in 5h`);
        // The job's own watch is said on the job's row, not again as a row of its own.
        expect(text).not.toContain(`Background job "Run the web e2e suite"`);
    });

    it(`offers a server left for the person in Preview, and stops it without waking anything`, async () => {
        roster.jobs = [job({ id: `web`, label: `Start the web dev server`, handed: true, ports: [5173] })];
        const element = mount();
        const text = element.querySelector(`.chat-left-running`)?.textContent ?? ``;
        expect(text).toContain(`The agent left these running for you.`);
        expect(text).toContain(`Left running for you on :5173 · 1m 5s`);

        labelled(element, `Open its preview`)?.click();
        expect(previewed).toHaveBeenCalledWith(expect.anything(), `port:5173`);

        labelled(element, `Stop`)?.click();
        await nextTick();
        expect(stopJob).toHaveBeenCalledWith(`agent-1`, `web`);
    });

    it(`forwards a runner conversation's server through the runner before previewing it`, async () => {
        runner = `rog`;
        roster.jobs = [job({ id: `web`, label: `Start the web dev server`, handed: true, ports: [5173] })];
        const element = mount();
        labelled(element, `Open its preview`)?.click();
        await settled();
        expect(forwarded).toHaveBeenCalledWith(`rog`, 5173, `Start the web dev server`);
        expect(previewed).toHaveBeenCalledWith(expect.anything(), `port:rog:5173`);
    });

    it(`says why a runner's server would not preview, under the card`, async () => {
        runner = `rog`;
        roster.jobs = [job({ id: `web`, handed: true, ports: [5173] })];
        forwarded.mockImplementationOnce(() => Promise.reject(new Error(`The runner "rog" is offline.`)));
        const element = mount();
        labelled(element, `Open its preview`)?.click();
        await settled();
        await nextTick();
        expect(previewed).not.toHaveBeenCalled();
        expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(`The runner "rog" is offline.`);
    });

    // 2026-11-05: a server handed over before it listened showed "Left running for you on  · …" and a button that opened
    // nothing.
    it(`offers no Preview for a server left with no port yet, and names no empty port`, () => {
        roster.jobs = [job({ id: `web`, label: `Start staff panel (Vite)`, handed: true, ports: [] })];
        const element = mount();
        const text = element.querySelector(`.chat-left-running`)?.textContent ?? ``;
        expect(text).toContain(`Left running for you · 1m 5s`);
        expect(text).not.toContain(`Left running for you on`);
        expect(labelled(element, `Open its preview`)).toBeUndefined();
        expect(labelled(element, `Stop`)).toMatchObject({ disabled: false });
    });

    it(`lists a watch the agent armed with its pace and deadline, and disarms only it`, async () => {
        roster.watches = [watch({})];
        const element = mount();
        expect(element.textContent).toContain(`CI on the pushed branchChecks every 1m · gives up in 1h`);
        labelled(element, `Stop watching`)?.click();
        await nextTick();
        expect(stopWatching).toHaveBeenCalledWith(`agent-1`, `watch-1`);
    });

    it(`draws a job being stopped as stopping, with no second Stop to press`, () => {
        roster.jobs = [job({ id: `web`, handed: true, ports: [5173], stoppedBy: `person` })];
        const element = mount();
        expect(element.textContent).toContain(`Stopping…`);
        expect(labelled(element, `Stop`)).toBeUndefined();
        expect(labelled(element, `Open its preview`)).toBeUndefined();
    });

    it(`says the daemon's word when nothing was stopped, rather than reading it as done`, async () => {
        roster.jobs = [job({ id: `web`, handed: true, ports: [5173] })];
        // Answered, not thrown: the daemon heard the press and stopped nothing.
        stopJob.mockImplementationOnce(() => Promise.resolve({ stopped: false, stopReason: `that job has already ended` }));
        const element = mount();
        labelled(element, `Stop`)?.click();
        await settled();
        expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(`that job has already ended`);
    });

    it(`says why a stop was refused, under the card`, async () => {
        roster.jobs = [job({ id: `web`, handed: true, ports: [5173] })];
        stopJob.mockImplementationOnce(() => Promise.reject(new Error(`sandbox unreachable`)));
        const element = mount();
        labelled(element, `Stop`)?.click();
        await settled();
        expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(`sandbox unreachable`);
    });

    // The card goes whenever the pane does; the stop it pressed goes on, and a refusal leaves the job running.
    it(`holds a stop still out when the card is drawn again, and says a refusal that came while it was gone`, async () => {
        roster.jobs = [job({ id: `web`, handed: true, ports: [5173] })];
        let refuse: (error: Error) => void = () => undefined;
        stopJob.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
        labelled(mount(), `Stop`)?.click();
        await nextTick();
        app?.unmount();
        document.body.innerHTML = ``;

        const again = mount();
        expect(labelled(again, `Stop`)?.disabled).toBe(true);
        app?.unmount();
        document.body.innerHTML = ``;

        refuse(new Error(`sandbox unreachable`));
        await Promise.resolve();
        await Promise.resolve();
        const back = mount();
        await nextTick();
        expect(labelled(back, `Stop`)?.disabled).toBe(false);
        expect(back.querySelector(`[role="alert"]`)?.textContent).toContain(`sandbox unreachable`);
        expect(stopJob).toHaveBeenCalledTimes(1);
    });
});
