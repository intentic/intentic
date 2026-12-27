import "@intentic/testing/dom";
import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { nextTick, shallowRef } from "vue";
import { mounting } from "../../../../testing/mounting";

const roster: { jobs?: AgentJob[]; watches?: AgentWatch[]; runner?: string } = {};
const streaming = shallowRef(false);
// What a stop answers: whether anything stopped, and why not (useAgents-actions.ts StopOutcome).
type Outcome = { stopped: boolean; stopReason?: string };
const stopJob = jest.fn<(id: string, jobId: string) => Promise<Outcome>>();
const stopWatching = jest.fn<(id: string, watchId?: string) => Promise<Outcome>>();
const previewed = jest.fn<(router: unknown, target?: string) => void>();
const forwarded = jest.fn<(on: string, port: number, detail?: string) => Promise<{ id: string }>>();

jest.doMock("../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ agentById: () => roster, stopJob, stopWatching }) }));
jest.doMock("../../../../models/conversations/panel/useChat-view", () => ({ usePaneView: () => ({ conversation: shallowRef({ conversationId: `agent-1` }), streaming }) }));
jest.doMock("../../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ reachable: shallowRef(true) }) }));
jest.doMock("../../../../models/conversations/tools/chatToolSurface", () => ({ useChatSurface: () => ({ watchTerminal: jest.fn() }) }));
jest.doMock("../../../../workbench/browsers/browsersSurface", () => ({ openPreviewBeside: previewed }));
jest.doMock("vue-router", () => ({ useRouter: () => ({}) }));
jest.doMock("../../../../models/preview/runnerPreviews", () => ({ previewRunnerPort: forwarded }));

const { default: ChatLeftRunning } = await import("./ChatLeftRunning.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const mount = mounting();
const card = () => {
    const element = mount(ChatLeftRunning);
    const button = (text: string) => [...element.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === text || each.getAttribute(`aria-label`) === text);
    return {
        element,
        button,
        /** Opens all of them over the chat, as pressing how many more there are does. */
        list: async (): Promise<{ rows: () => string[]; press: (row: number, text: string) => Promise<void> }> => {
            const count = element.querySelector<HTMLElement>(`[data-dock-list]`)!;
            // A panel closes over an anchor with no size, which is every element here.
            jest.spyOn(count, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24));
            count.click();
            await settled();
            const rows = () => [...document.querySelectorAll<HTMLElement>(`[data-left-running-row]`)];
            return {
                rows: () => rows().map((row) => row.textContent ?? ``),
                press: async (row, text) => {
                    [...rows()[row]!.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === text || each.getAttribute(`aria-label`) === text)!.click();
                    await settled();
                },
            };
        },
        said: (): string => element.textContent ?? ``,
        alert: () => element.querySelector(`[role="alert"]`)?.textContent,
        press: async (text: string): Promise<void> => {
            button(text)!.click();
            await settled();
        },
    };
};
// A press's async work, through the operation that holds it, to the render it ends in.
const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 6; turn += 1) {
        await nextTick();
    }
};

const NOW = 10_000_000;
const SERVER: AgentJob = { id: `web`, label: `Start the web dev server`, session: `agent-1`, startedAt: NOW - 65_000, handed: true, ports: [5173] };
const WATCH: AgentWatch = { id: `watch-1`, note: `CI on the pushed branch`, intervalSeconds: 60, deadlineAt: NOW + 3_600_000 };

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    Object.assign(roster, { jobs: [SERVER], watches: undefined, runner: undefined });
    streaming.value = false;
    stopJob.mockReset().mockResolvedValue({ stopped: true });
    stopWatching.mockReset().mockResolvedValue({ stopped: true });
    previewed.mockReset();
    forwarded.mockReset().mockImplementation(async (on, port) => ({ id: `port:${on}:${port}` }));
});
afterEach(() => {
    forgetOperations();
    jest.useRealTimers();
});

it(`is not drawn while a turn streams, whose own status line speaks for it, nor for a job that ended`, () => {
    streaming.value = true;
    expect(card().said()).toBe(``);
    streaming.value = false;
    roster.jobs = [{ ...SERVER, endedAt: NOW - 1_000, exitCode: 0 }];
    expect(card().said()).toBe(``);
});

it(`says a finished turn's chat still wakes by itself, on a job's own row and not again on its watch's`, () => {
    roster.jobs = [{ ...SERVER, id: `e2e`, label: `Run the web e2e suite`, handed: false, ports: [], watch: `watch-e2e` }];
    roster.watches = [{ ...WATCH, id: `watch-e2e`, note: `Background job "Run the web e2e suite"` }];
    const text = card().said();
    expect(text).toContain(`Wakes this chat when it exits · 1m 5s, gives up in 1h`);
    expect(text).not.toContain(`Background job`);
});

it(`says the first of several with its own presses, one at a prompt before the rest, and lists them all`, async () => {
    roster.watches = [WATCH];
    const several = card();
    expect([several.said().includes(SERVER.label), several.said().includes(WATCH.note), several.button(`Stop`)?.disabled]).toEqual([true, false, false]);
    expect(several.said()).toContain(`+1`);
    const listed = (await several.list()).rows();
    expect([listed.length, listed[0]?.includes(SERVER.label), listed[1]?.includes(WATCH.note)]).toEqual([2, true, true]);
    document.body.replaceChildren();
    roster.jobs = [SERVER, { ...SERVER, id: `login`, label: `Sign in to npm`, handed: false, ports: [], inputWait: { program: `npm`, since: NOW - 1_000 } }];
    const stuck = card();
    expect([stuck.said().includes(`Sign in to npm`), stuck.said().includes(SERVER.label)]).toEqual([true, false]);
});

it(`stops the one job or watch pressed`, async () => {
    roster.watches = [WATCH];
    const { press, list } = card();
    await press(`Stop`);
    await (await list()).press(1, `Stop watching`);
    expect([stopJob.mock.calls, stopWatching.mock.calls]).toEqual([[[`agent-1`, `web`]], [[`agent-1`, `watch-1`]]]);
});

it(`opens a server's preview, forwarding a runner conversation's through the runner first, or saying why not`, async () => {
    await card().press(`Open its preview`);
    roster.runner = `studio`;
    await card().press(`Open its preview`);
    expect(previewed.mock.calls.map(([, target]) => target)).toEqual([`port:5173`, `port:studio:5173`]);
    forgetOperations();

    forwarded.mockRejectedValue(new Error(`The runner "studio" is offline.`));
    const { press, alert } = card();
    await press(`Open its preview`);
    expect(previewed).toHaveBeenCalledTimes(2);
    expect(alert()).toContain(`The runner "studio" is offline.`);
});

// 2026-11-05: a server handed over before it listened showed a button that opened nothing.
it(`offers no preview for a server with no port yet, nor any press for one being stopped`, () => {
    roster.jobs = [{ ...SERVER, ports: [] }];
    const early = card();
    expect([early.button(`Open its preview`), early.button(`Stop`)?.disabled]).toEqual([undefined, false]);
    roster.jobs = [{ ...SERVER, stoppedBy: `person` }];
    const stopping = card();
    expect([stopping.button(`Open its preview`), stopping.button(`Stop`)]).toEqual([undefined, undefined]);
});

// Answered, not thrown: the daemon heard the press and stopped nothing.
it(`says the daemon's word when nothing was stopped, rather than reading it as done`, async () => {
    stopJob.mockResolvedValue({ stopped: false, stopReason: `that job has already ended` });
    const { press, alert } = card();
    await press(`Stop`);
    expect(alert()).toContain(`that job has already ended`);
});

// The card goes whenever the pane does; the stop it pressed goes on, and a refusal leaves the job running.
it(`holds a stop still out when the card is drawn again, and says a refusal that came while it was gone`, async () => {
    const answer = Promise.withResolvers<Outcome>();
    stopJob.mockReturnValue(answer.promise);
    await card().press(`Stop`);
    document.body.replaceChildren();
    expect(card().button(`Stop`)?.disabled).toBe(true);
    answer.reject(new Error(`sandbox unreachable`));
    await settled();
    const back = card();
    expect([back.button(`Stop`)?.disabled, back.alert()]).toEqual([false, expect.stringContaining(`sandbox unreachable`)]);
    expect(stopJob).toHaveBeenCalledTimes(1);
});
