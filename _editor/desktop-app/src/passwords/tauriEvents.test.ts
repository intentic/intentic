import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { PasswordsEvent } from "@intentic/ext-passwords/app";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { pollPasswordEvents, whileSeen } from "./tauriEvents";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    clearMocks();
});

it(`reads often while the reader is in the window, now and then behind another, never out of sight, and at once when it is back`, async () => {
    let [shown, focused] = [false, false];
    let changed: () => void = () => undefined;
    let reads = 0;
    const slow = Promise.withResolvers<void>();
    let read = (): Promise<void> => Promise.resolve();
    const stop = whileSeen(
        () => {
            reads += 1;
            return read();
        },
        { near: 1_000, away: 10_000 },
        { onScreen: () => shown, focused: () => focused, follow: (heard) => {
                changed = heard;
                return () => undefined;
            } },
    );
    const after = async (ms: number, now: { shown?: boolean; focused?: boolean } = {}): Promise<number> => {
        ({ shown, focused } = { shown, focused, ...now });
        changed();
        const before = reads;
        await advanceTimersByTimeAsync(ms);
        return reads - before;
    };
    expect(await after(60_000)).toBe(0);
    expect(await after(1, { shown: true, focused: true })).toBe(1);
    expect(await after(3_000)).toBe(3);
    expect(await after(9_000, { focused: false })).toBe(0);
    expect(await after(2_000)).toBe(1);
    expect(await after(60_000, { shown: false })).toBe(0);

    // One at a time, however long it takes, and none after the stop, even one it interrupts.
    read = () => slow.promise;
    expect(await after(60_000, { shown: true })).toBe(1);
    stop();
    slow.resolve();
    expect(await after(60_000)).toBe(0);
});

it(`hears a capture made since the last read as a toast`, async () => {
    const line = { at: Date.now() + 1, op: `capture`, outcome: `saved`, secret: `GITHUB_COM`, program: `firefox` };
    mockIPC(() => JSON.stringify({ ok: true, lines: [{ ...line, at: Date.now() - 1, secret: `OLD` }, line] }));
    const heard: PasswordsEvent[] = [];
    const stop = pollPasswordEvents((event) => heard.push(event), { requests: async () => [], titleOf: async () => `GitHub` });
    await advanceTimersByTimeAsync(1);
    stop();
    expect(heard).toEqual([{ kind: `captured`, outcome: `saved`, name: `GITHUB_COM`, title: `GitHub`, via: `firefox`, at: line.at }]);
});
