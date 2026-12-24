import "@intentic/testing/dom";
import { realSleep } from "@intentic/testing/bun";

// Before the modules load: each arms its clock as it does.
jest.useFakeTimers();
const { touchWindow } = await import("./inputAway");
const { attend, attended, receiveAttendanceNote, UNATTENDED_AFTER_MS } = await import("./attended");

const MINUTE_MS = 60_000;

// What this window says to the app's others.
const channel = new BroadcastChannel(`intentic.attended`);
const heard: unknown[] = [];
channel.addEventListener(`message`, ({ data }) => heard.push(data));
const said = async (): Promise<readonly unknown[]> => {
    await realSleep(20);
    return heard.splice(0);
};

beforeEach(() => {
    touchWindow();
    attend();
});

afterAll(() => {
    channel.close();
    jest.useRealTimers();
});

describe(`whether anybody is using the app`, () => {
    it(`is so until half an hour after the last touch, and again at the next one`, () => {
        jest.advanceTimersByTime(20 * MINUTE_MS);
        touchWindow();
        jest.advanceTimersByTime(UNATTENDED_AFTER_MS - 1);
        expect(attended.value).toBe(true);

        jest.advanceTimersByTime(1);
        expect(attended.value).toBe(false);

        window.dispatchEvent(new Event(`keydown`));
        expect(attended.value).toBe(true);
    });

    it(`counts a window given the focus, untouched as it is, for another half hour`, () => {
        jest.advanceTimersByTime(UNATTENDED_AFTER_MS);
        expect(attended.value).toBe(false);

        window.dispatchEvent(new Event(`focus`));
        expect(attended.value).toBe(true);

        jest.advanceTimersByTime(UNATTENDED_AFTER_MS);
        expect(attended.value).toBe(false);
    });
});

describe(`the app's other windows`, () => {
    it(`are asked when this one goes quiet, and told when somebody is back`, async () => {
        await said();
        jest.advanceTimersByTime(UNATTENDED_AFTER_MS);
        expect(await said()).toEqual([{ kind: `ask` }]);

        touchWindow();
        expect(await said()).toEqual([{ kind: `used`, at: Date.now() }]);
    });

    it(`keep this one reading for half an hour from their own last touch, not from their answer`, () => {
        jest.advanceTimersByTime(UNATTENDED_AFTER_MS);
        receiveAttendanceNote({ kind: `used`, at: Date.now() - 10 * MINUTE_MS });
        expect(attended.value).toBe(true);

        jest.advanceTimersByTime(20 * MINUTE_MS);
        expect(attended.value).toBe(false);
    });

    it(`are answered with when this one was last touched, and not at all once it is quiet too`, async () => {
        const touchedAt = Date.now();
        await said();
        jest.advanceTimersByTime(25 * MINUTE_MS);
        receiveAttendanceNote({ kind: `ask` });
        expect(await said()).toEqual([{ kind: `used`, at: touchedAt }]);

        jest.advanceTimersByTime(5 * MINUTE_MS);
        await said();
        receiveAttendanceNote({ kind: `ask` });
        expect(await said()).toEqual([]);
    });
});
