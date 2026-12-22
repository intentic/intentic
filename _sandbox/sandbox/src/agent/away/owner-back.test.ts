import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { memorySettingsStore } from "../../harness/route-stores.testing.js";
import { endLeavingOnReturn, GONE_MS } from "./owner-back.js";

const START = Date.parse("2026-12-22T21:00:00Z");

// An editor people come to and go from, on a clock the test turns.
const editor = ({ there, leftAt }: { readonly there: boolean; readonly leftAt?: number }) => {
    const settings = memorySettingsStore({ whenAway: { ...SandboxSettingsSchema.parse({}).whenAway, afterMinutes: 60, ...(leftAt === undefined ? {} : { leftAt }) } });
    let people = there ? ["Ann"] : [];
    let at = START;
    let heard: () => void = () => undefined;
    const failed: unknown[] = [];
    const stop = endLeavingOnReturn({
        settings,
        atEditor: () => people,
        onPresence: (listener) => {
            heard = listener;
            return () => {
                heard = () => undefined;
            };
        },
        failed: (error) => failed.push(error),
        clock: () => at,
    });
    const now = async (present: boolean, after: number): Promise<void> => {
        at += after;
        people = present ? ["Ann"] : [];
        heard();
        await Promise.resolve();
    };
    return {
        leave: (after = 0) => now(false, after),
        back: (after: number) => now(true, after),
        leftAt: async () => (await settings.get()).whenAway.leftAt,
        settings,
        failed,
        stop,
    };
};

test("the owner back at the editor is no longer leaving, and nothing else they chose moves", async () => {
    const at = editor({ there: true, leftAt: START });
    await at.leave(5_000);
    expect(await at.leftAt()).toBe(START);
    await at.back(8 * 60 * GONE_MS);
    expect((await at.settings.get()).whenAway).toEqual({ carryOn: true, afterMinutes: 60, questions: "decide" });
    expect(at.failed).toEqual([]);
});

test("a tab reloaded or a glance at another window is not coming back", async () => {
    const at = editor({ there: true, leftAt: START });
    await at.leave(5_000);
    await at.back(GONE_MS - 1);
    expect(await at.leftAt()).toBe(START);
    // Still at it, by another report: nobody left in between.
    await at.back(10 * GONE_MS);
    expect(await at.leftAt()).toBe(START);
});

test("counted from the press where the editor was already empty, and from the boot where nobody was there yet", async () => {
    const pressed = editor({ there: false, leftAt: START + 10 * GONE_MS });
    await pressed.back(10 * GONE_MS + 5_000);
    expect(await pressed.leftAt()).toBe(START + 10 * GONE_MS);

    // After a restart the editor left open connects again in seconds, which is nobody arriving.
    const rebooted = editor({ there: false, leftAt: START - 60 * GONE_MS });
    await rebooted.back(5_000);
    expect(await rebooted.leftAt()).toBe(START - 60 * GONE_MS);
    await rebooted.leave(5_000);
    await rebooted.back(GONE_MS);
    expect(await rebooted.leftAt()).toBeUndefined();
});

test("nobody said they were leaving: a return writes nothing", async () => {
    const at = editor({ there: true });
    const before = await at.settings.get();
    await at.leave(5_000);
    await at.back(10 * GONE_MS);
    expect(await at.settings.get()).toEqual(before);
    at.stop();
});
