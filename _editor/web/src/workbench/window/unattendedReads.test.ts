import "@intentic/testing/dom";
import { QueryClient, QueryObserver } from "@tanstack/vue-query";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";

// Before the modules load: each arms its clock as it does.
jest.useFakeTimers();
const { touchWindow } = await import("./inputAway");
const { attend, attended, UNATTENDED_AFTER_MS } = await import("./attended");
const { receiveDesktopShown } = await import("./onScreen");
const { startUnattendedReads, UNATTENDED_LOOK_MS } = await import("./unattendedReads");

const SECOND_MS = 1_000;

let client: QueryClient;
const running: (() => void)[] = [];

// A read on screen, asked every `everyMs` where a timer reads it; counted, and failing for as long as `fails` says.
const shown = (key: string, everyMs: number | (() => number | false) | false, fails: () => boolean = () => false): (() => number) => {
    let reads = 0;
    const observer = new QueryObserver(client, {
        queryKey: [key],
        queryFn: () => {
            reads += 1;
            return fails() ? Promise.reject(new Error(`unreachable`)) : Promise.resolve(reads);
        },
        refetchInterval: everyMs,
        staleTime: 0,
    });
    running.push(observer.subscribe(() => undefined));
    return () => {
        const since = reads;
        reads = 0;
        return since;
    };
};

const leaveAlone = async (): Promise<void> => {
    await advanceTimersByTimeAsync(UNATTENDED_AFTER_MS);
    expect(attended.value).toBe(false);
};

beforeEach(() => {
    touchWindow();
    attend();
    client = new QueryClient();
    client.mount();
    const scope = effectScope();
    scope.run(() => startUnattendedReads(client));
    running.push(() => scope.stop(), () => client.unmount(), () => client.clear());
});

afterEach(() => {
    for (const stop of running.splice(0)) {
        stop();
    }
    receiveDesktopShown(true);
});

afterAll(() => jest.useRealTimers());

describe(`a window on screen with nobody using the app`, () => {
    it(`reads once a minute what a timer read every few seconds, a timer slower than that at its own pace, and nothing else`, async () => {
        const fast = shown(`metrics`, 3 * SECOND_MS);
        const chosen = shown(`sync`, () => 5 * SECOND_MS);
        const slow = shown(`advice`, 5 * UNATTENDED_LOOK_MS);
        const still = shown(`files`, false);
        await leaveAlone();
        [fast, chosen, slow, still].forEach((reads) => reads());

        await advanceTimersByTimeAsync(10 * UNATTENDED_LOOK_MS);

        expect([fast(), chosen(), slow(), still()]).toEqual([10, 10, 2, 0]);
    });

    it(`reads what pushes name once a minute, however many there were`, async () => {
        const roster = shown(`agents`, false);
        await leaveAlone();
        roster();

        for (let push = 0; push < 50; push += 1) {
            await invalidatePushedQueries(client, { queryKey: [`agents`] });
            await advanceTimersByTimeAsync(SECOND_MS);
        }
        expect(roster()).toBe(0);

        await advanceTimersByTimeAsync(10 * SECOND_MS);
        expect(roster()).toBe(1);

        await advanceTimersByTimeAsync(UNATTENDED_LOOK_MS);
        expect(roster()).toBe(0);
    });

    it(`asks again at the next look after a read that failed`, async () => {
        let down = false;
        const metrics = shown(`metrics`, 3 * SECOND_MS, () => down);
        await leaveAlone();
        down = true;
        metrics();
        await advanceTimersByTimeAsync(3 * UNATTENDED_LOOK_MS);
        expect(metrics()).toBe(3);

        down = false;
        await advanceTimersByTimeAsync(UNATTENDED_LOOK_MS);
        expect(metrics()).toBe(1);
        expect(client.getQueryState([`metrics`])).toMatchObject({ status: `success`, fetchStatus: `idle` });
    });

    it(`reads at once when somebody touches it, and at its usual pace from there`, async () => {
        const metrics = shown(`metrics`, 3 * SECOND_MS);
        const roster = shown(`agents`, false);
        await leaveAlone();
        await invalidatePushedQueries(client, { queryKey: [`agents`] });
        metrics();
        roster();

        touchWindow();
        await advanceTimersByTimeAsync(0);
        expect([metrics(), roster()]).toEqual([1, 1]);

        await advanceTimersByTimeAsync(9 * SECOND_MS);
        expect(metrics()).toBe(3);
    });

    it(`reads nothing out of sight, and at once when it is brought back untouched`, async () => {
        const metrics = shown(`metrics`, 3 * SECOND_MS);
        await leaveAlone();
        receiveDesktopShown(false);
        await advanceTimersByTimeAsync(0);
        metrics();
        await advanceTimersByTimeAsync(10 * UNATTENDED_LOOK_MS);
        expect(metrics()).toBe(0);

        receiveDesktopShown(true);
        await advanceTimersByTimeAsync(0);
        expect(attended.value).toBe(true);
        expect(metrics()).toBe(1);
    });
});
