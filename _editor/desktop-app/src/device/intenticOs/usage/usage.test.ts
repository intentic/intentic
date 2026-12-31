import "@intentic/testing/dom";
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "../golden.testing";

// What uses the computer as System settings reads it, over Tauri's own IPC mock: no oftener than it could say something
// new, and what was kept is deleted only after a yes.

const recorded = example(GOLDEN.usage, 0);
const off = example(GOLDEN.usage, 1);

let calls: [string, Record<string, unknown>][] = [];
let answer: IntenticOsUsage = recorded;
let refuse: string | undefined;

beforeEach(() => {
    calls = [];
    answer = recorded;
    refuse = undefined;
    mockIPC((command, args) => {
        // SAFETY: every command here sends its arguments by name.
        calls.push([command, (args ?? {}) as Record<string, unknown>]);
        if (refuse !== undefined) {
            throw new Error(refuse);
        }
        return command === `os_telemetry_show` ? { ...answer } : command === `os_telemetry_capture` ? `At 14:02\n\n` : null;
    });
});
afterEach(clearMocks);

const load = async () => {
    const usage = await freshImport<typeof import("./usage")>("./usage", import.meta.url);
    const { osQuestion } = await import("../system");
    return { ...usage, osQuestion };
};
const said = (command: string): Record<string, unknown>[] => calls.filter(([each]) => each === command).map(([, args]) => args);

it(`reads the last hour in the steps of its chart, once however often it is asked for, and again after a change`, async () => {
    const { loadUsage, usage, lastHour } = await load();
    await Promise.all([loadUsage(), loadUsage()]);
    await loadUsage();
    expect(said(`os_telemetry_show`)).toEqual([{ since: expect.any(Number), steps: 30 }]);
    expect(Math.round((Date.now() - Number(said(`os_telemetry_show`)[0]?.[`since`])) / 60_000)).toBe(60);
    expect(usage.value).toEqual(recorded);
    expect(lastHour.value).toEqual(recorded);
    await loadUsage(true);
    expect(said(`os_telemetry_show`)).toHaveLength(2);
});

it(`holds each time shown by itself`, async () => {
    const { loadUsage, usage, lastHour, span } = await load();
    await loadUsage();
    span.value = `weeks`;
    expect(usage.value).toBeUndefined();
    await loadUsage();
    expect(said(`os_telemetry_show`).map(({ steps }) => steps)).toEqual([30, 56]);
    expect(usage.value).toEqual(recorded);
    expect(lastHour.value).toEqual(recorded);
});

it(`says why the first figures could not be read, and keeps those it has through one bad answer`, async () => {
    const { loadUsage, usage, usageError } = await load();
    refuse = `the base did not answer`;
    await loadUsage();
    expect([usage.value, usageError.value]).toEqual([undefined, `Error: the base did not answer`]);
    refuse = undefined;
    await loadUsage();
    expect([usage.value, usageError.value]).toEqual([recorded, undefined]);
    refuse = `the base did not answer`;
    await loadUsage(true);
    expect([usage.value, usageError.value]).toEqual([recorded, undefined]);
});

it(`deletes what was kept only after a yes`, async () => {
    const { loadUsage, setTelemetry, usage, osQuestion } = await load();
    await loadUsage();
    const asked = setTelemetry(`off`);
    await waitFor(() => expect(osQuestion.value).toMatchObject({ destructive: true }));
    osQuestion.value?.answer(false);
    await asked;
    expect(said(`os_telemetry_set`)).toEqual([]);
    const again = setTelemetry(`off`);
    await waitFor(() => expect(osQuestion.value).toMatchObject({ destructive: true }));
    answer = off;
    osQuestion.value?.answer(true);
    await again;
    expect(said(`os_telemetry_set`)).toEqual([{ telemetry: `off` }]);
    expect(usage.value?.telemetry).toBe(`off`);
});

it(`asks nothing before the others, and says why a change was refused`, async () => {
    const { loadUsage, setTelemetry, telemetryError, telemetryChanging, osQuestion } = await load();
    await loadUsage();
    refuse = `the settings are held`;
    await setTelemetry(`local`);
    expect(osQuestion.value).toBeUndefined();
    expect(telemetryError.value).toContain(refuse);
    expect(telemetryChanging.value).toBeUndefined();
});

it(`reads a closer look once, and again after it could not`, async () => {
    const { looks, readLook } = await load();
    refuse = `no such capture`;
    await readLook(7);
    expect(looks.value.get(7)?.error).toContain(refuse);
    refuse = undefined;
    await readLook(7);
    await readLook(7);
    expect(looks.value.get(7)).toEqual({ text: `At 14:02` });
    expect(said(`os_telemetry_capture`)).toEqual([{ at: 7 }, { at: 7 }]);
});
