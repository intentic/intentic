// A watching session's events as they grow: read from the start, then from the last one in hand once the session moves
// on, until it has stopped and been read to its end; a session that is gone is said so, once.
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { WatchEvent, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import type { WatchEventsQuery, WatchEventsRead } from "@intentic/sandbox-contract/schemas/camera-sessions";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { watchEventsViews, type WatchEventsSeams } from "./watchEvents";

const session = (state: WatchingSession[`state`]): WatchingSession => ({
    id: `w`,
    camera: `rog:default`,
    label: `Webcam`,
    state,
    startedAt: `2026-12-02T09:00:00.000Z`,
    wakeOnChange: false,
    framesDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/camera/watching/w/frames`,
    eventsPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/camera/watching/w/events.jsonl`,
    frames: 0,
    changes: 0,
    endsAt: `2026-12-02T13:00:00.000Z`,
});

const frameAt = (at: string): WatchEvent => ({ type: `frame`, at, file: `${at}.jpg`, why: `interval` });

const collect = async (seams: WatchEventsSeams): Promise<{ readonly views: WatchEventsRead[`events`][]; readonly missing: boolean[] }> => {
    const views: WatchEventsRead[`events`][] = [];
    const missing: boolean[] = [];
    for await (const view of watchEventsViews(seams, `w`, new AbortController().signal)) {
        views.push([...view.events]);
        missing.push(view.missing);
    }
    return { views, missing };
};

it("reads on from the last event when the session moves on, and stops once it has stopped", async () => {
    const asked: WatchEventsQuery[] = [];
    const answers: WatchEventsRead[] = [
        { session: session(`watching`), events: [frameAt(`2026-12-02T09:00:08.000Z`)], more: false },
        { session: session(`stopped`), events: [frameAt(`2026-12-02T09:00:16.000Z`), { type: `stopped`, at: `2026-12-02T09:00:20.000Z`, reason: `asked` }], more: false },
    ];
    let nexts = 0;
    const { views } = await collect({
        read: async (input) => {
            asked.push(input);
            return answers.shift() ?? answers[0]!;
        },
        next: async () => {
            nexts += 1;
        },
        wait: async () => undefined,
    });
    expect(asked.map((input) => input.since)).toEqual([undefined, `2026-12-02T09:00:08.000Z`]);
    expect(views.map((events) => events.length)).toEqual([1, 3]);
    expect(nexts).toBe(1);
});

it("reads again at once while more follow, and says a session that is gone", async () => {
    const answers: (WatchEventsRead | Error)[] = [
        { session: session(`watching`), events: [frameAt(`2026-12-02T09:00:08.000Z`)], more: true },
        new SandboxHttpError(404, `No watching session is called "w".`, {}),
    ];
    let nexts = 0;
    const { views, missing } = await collect({
        read: async () => {
            const answer = answers.shift();
            if (answer instanceof Error || answer === undefined) {
                throw answer ?? new Error(`asked too often`);
            }
            return answer;
        },
        next: async () => {
            nexts += 1;
        },
        wait: async () => undefined,
    });
    expect(nexts).toBe(0);
    expect(missing).toEqual([false, true]);
    expect(views.at(-1)).toHaveLength(1);
});
