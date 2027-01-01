import "@intentic/testing/dom";
import { type EffectScope, effectScope, nextTick, ref } from "vue";
import type { OsStatus } from "./osStatus";

const posted = jest.fn<(notice: { title: string }) => void>();
jest.doMock(`../../app/environments/desktopNotices`, () => ({ postDesktopNotice: posted, withdrawDesktopNotice: () => {} }));

const { batteryNews, useBatteryNotice } = await import("./batteryNotice");
type BatteryLevel = NonNullable<Parameters<typeof batteryNews>[1]>;

const at = (percent: number | null, charging: boolean | null = false) => ({ battery: true, percent, charging });

test("a battery that runs down is said twice, each level once, and forgotten once it charges", () => {
    let said: BatteryLevel | undefined;
    const heard: string[] = [];
    for (const reading of [at(40), at(15.4), at(15), at(12), at(7), at(6), at(3), at(4, true), at(9, true), at(9), at(5)]) {
        const news = batteryNews(reading, said);
        if (news !== undefined) {
            heard.push(`${reading.percent}: ${news}`);
            said = news === `gone` ? undefined : news;
        }
    }
    expect(heard).toEqual([`15: 15`, `7: 7`, `4: gone`, `9: 15`, `5: 7`]);
});

test("a machine that starts nearly empty says the worse of the two", () => {
    expect(batteryNews(at(5), undefined)).toBe(7);
});

test("a battery that says too little says nothing", () => {
    for (const reading of [null, { battery: false, percent: null, charging: null }, at(null), at(5, null)]) {
        expect(batteryNews(reading, undefined)).toBeUndefined();
    }
});

/** The browser's one lock, as its windows have it: whoever asks while it is held waits for its turn, or is told at once. */
const oneLock = (): Pick<LockManager, `request`> => {
    let last: Promise<unknown> = Promise.resolve();
    let held = 0;
    const request = async (_name: string, options: LockOptions, granted: (lock: Lock | null) => unknown): Promise<unknown> => {
        if (options.ifAvailable === true && held > 0) {
            return granted(null);
        }
        held += 1;
        const turn = last.then(() => (options.signal?.aborted === true ? undefined : granted({ name: `it`, mode: `exclusive` })));
        last = turn.finally(() => (held -= 1));
        return turn;
    };
    // SAFETY: the two ways batteryNotice.ts asks, and no other.
    return { request: request as LockManager[`request`] };
};

test("windows on two screens say it once between them, and the one left says the next", async () => {
    Object.defineProperty(navigator, `locks`, { value: oneLock(), configurable: true });
    const status = ref<OsStatus>();
    // SAFETY: only the battery is read of it.
    const falls = (percent: number): OsStatus => ({ power: at(percent) }) as OsStatus;
    const settle = async (): Promise<number> => {
        await nextTick();
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();
        return posted.mock.calls.length;
    };
    const open = (): EffectScope => {
        const scope = effectScope();
        scope.run(() => useBatteryNotice(status));
        return scope;
    };
    try {
        status.value = falls(14);
        const [first, second] = [open(), open()];
        expect(await settle(), `as both start`).toBe(1);
        status.value = falls(12);
        expect(await settle(), `said already`).toBe(1);
        first.stop();
        expect(await settle(), `said by the one that is gone`).toBe(1);
        status.value = falls(7);
        expect(await settle(), `little is left`).toBe(2);
        second.stop();
    } finally {
        Reflect.deleteProperty(navigator, `locks`);
    }
});
