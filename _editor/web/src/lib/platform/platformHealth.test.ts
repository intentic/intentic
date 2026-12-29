import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { isOutageStatus } from "./platformHealth";

// The one reading of the platform's health: which answers are an outage, that a down reading asks again by itself and
// only while down, and that turning up again is told once.

const probe = jest.fn<(url: string) => Promise<Response>>();
const load = () => freshImport<typeof import("./platformHealth")>("./platformHealth", import.meta.url);
const answer = (status: number) => async (): Promise<Response> => new Response(null, { status });

beforeEach(() => {
    jest.useFakeTimers({ now: 5_000 });
    probe.mockReset();
    stubGlobal(`fetch`, probe);
});
afterEach(() => {
    jest.useRealTimers();
    unstubAllGlobals();
});

it(`reads 500 and 502 through 599 as an outage, and every other status as an answer`, () => {
    expect([200, 401, 404, 499, 500, 501, 502, 530, 599, 600].filter(isOutageStatus)).toEqual([500, 502, 530, 599]);
});

it(`asks again every 15 seconds while down, one question at a time, and tells the recovery once`, async () => {
    const { platformHealth } = await load();
    const recovered = jest.fn();
    platformHealth.onRecovered(recovered);
    platformHealth.noteStatus(401);
    expect(platformHealth.state.value).toBe(`up`);
    platformHealth.noteStatus(530);
    await advanceTimersByTimeAsync(1_000);
    platformHealth.noteUnreachable();
    expect([platformHealth.state.value, platformHealth.downSince.value]).toEqual([`down`, 5_000]);

    probe.mockRejectedValueOnce(new TypeError(`offline`)).mockImplementation(answer(200));
    await advanceTimersByTimeAsync(14_000);
    expect([probe.mock.calls.length, platformHealth.down.value]).toEqual([1, true]);
    await advanceTimersByTimeAsync(15_000);
    expect([probe.mock.calls.length, platformHealth.state.value, platformHealth.downSince.value]).toEqual([2, `up`, undefined]);
    platformHealth.noteStatus(200);
    await advanceTimersByTimeAsync(60_000);
    expect([probe.mock.calls.length, recovered.mock.calls.length]).toEqual([2, 1]);
});

it(`calls an outage lasting only once a call still fails 45 seconds into it, and starts over after an answer`, async () => {
    const { platformHealth } = await load();
    probe.mockImplementation(answer(502));
    platformHealth.noteStatus(502);
    await advanceTimersByTimeAsync(44_000);
    expect([platformHealth.down.value, platformHealth.lasting.value]).toEqual([true, false]);
    await advanceTimersByTimeAsync(1_000);
    expect(platformHealth.lasting.value).toBe(true);
    platformHealth.noteStatus(200);
    expect(platformHealth.lasting.value).toBe(false);
    platformHealth.noteStatus(502);
    expect([platformHealth.down.value, platformHealth.lasting.value]).toEqual([true, false]);
});

it(`stops asking once a call of the editor's own is answered`, async () => {
    const { platformHealth } = await load();
    platformHealth.noteUnreachable();
    platformHealth.noteStatus(200);
    await advanceTimersByTimeAsync(60_000);
    expect(probe).not.toHaveBeenCalled();
});

it.each<[string, () => Promise<Response>, `down` | `unknown`]>([
    [`an outage status`, answer(521), `down`],
    [`a call nothing answered`, () => Promise.reject(new TypeError(`Failed to fetch`)), `down`],
    // The caller's own abort says nothing of the platform.
    [`an abort`, () => Promise.reject(new DOMException(`aborted`, `AbortError`)), `unknown`],
])(`reads %s off a reported call and hands the caller what it got`, async (_what, send, state) => {
    const { platformHealth, reportedFetch } = await load();
    const [got, sent] = await Promise.allSettled([reportedFetch(send), send()]);
    expect(got.status).toBe(sent.status);
    expect(platformHealth.state.value).toBe(state);
});
