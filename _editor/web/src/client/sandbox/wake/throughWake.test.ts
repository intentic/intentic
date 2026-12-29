import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { SandboxHttpError } from "../sandboxHttpError";
import { throughWake } from "./throughWake";

// What a page asks of a sandbox that is on its way up from sleep, and how long it goes on asking.

// The edge's own, for a sandbox it holds no tunnel of.
const silent = (): SandboxHttpError => new SandboxHttpError(502, `Request failed (502).`);
const MINUTE = 60_000;

// What came of it, once it has.
const heard = (asked: Promise<string>): { answer?: string; error?: unknown } => {
    const of: { answer?: string; error?: unknown } = {};
    asked.then(
        (answer) => (of.answer = answer),
        (error: unknown) => (of.error = error),
    );
    return of;
};

beforeEach(() => {
    activeSandboxId.value = `s1`;
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    sandboxIs(`idle`);
    activeSandboxId.value = undefined;
});

it(`asks again once the sandbox answers, and not before`, async () => {
    const ask = jest.fn(async (): Promise<string> => `open`).mockRejectedValueOnce(silent());
    const of = heard(throughWake(ask));
    await jest.advanceTimersByTimeAsync(0);
    // Its own dial has found out by now.
    sandboxIs(`away`);
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect([ask.mock.calls.length, of]).toEqual([1, {}]);
    sandboxIs(`online`);
    await jest.advanceTimersByTimeAsync(0);
    expect([ask.mock.calls.length, of]).toEqual([2, { answer: `open` }]);
});

it(`asks again where this page has not found out that it sleeps`, async () => {
    const ask = jest
        .fn(async (): Promise<string> => `open`)
        .mockRejectedValueOnce(silent())
        .mockRejectedValueOnce(new TypeError(`Failed to fetch`));
    const of = heard(throughWake(ask));
    await jest.advanceTimersByTimeAsync(2_000);
    expect([ask.mock.calls.length, of]).toEqual([3, { answer: `open` }]);
});

it(`takes the sandbox's own refusal for its answer`, async () => {
    const refusal = new SandboxHttpError(502, `No such app.`, { message: `No such app.` });
    const ask = jest.fn(async (): Promise<string> => {
        throw refusal;
    });
    const of = heard(throughWake(ask));
    await jest.advanceTimersByTimeAsync(0);
    expect([ask.mock.calls.length, of]).toEqual([1, { error: refusal }]);
});

it(`gives up on one that never comes`, async () => {
    const last = silent();
    const ask = jest.fn(async (): Promise<string> => {
        throw last;
    });
    sandboxIs(`away`);
    const of = heard(throughWake(ask));
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(of).toEqual({});
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(of).toEqual({ error: last });
});

it(`asks nothing more once nobody waits for it`, async () => {
    let isOver = false;
    const last = silent();
    const ask = jest.fn(async (): Promise<string> => {
        throw last;
    });
    const of = heard(throughWake(ask, () => isOver));
    await jest.advanceTimersByTimeAsync(500);
    isOver = true;
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect([ask.mock.calls.length, of]).toEqual([1, { error: last }]);
});
