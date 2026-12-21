import { HOST_CRASH_LOOKBACK_MS, type HostCrashEvent } from "@intentic/sandbox-contract/schemas/hosts";
import { GpuSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { type HostCrashRow, parseCrashRows } from "../../system/boot/restarts/host-crash-rows.js";
import type { GpuHold } from "./gpu-use.js";
import { crashesOf, liftsUnheldPause, pauseReason, resetToPause, selfDoors, unheard } from "./host-crashes.js";

const NOW = Date.UTC(2026, 10, 2, 19, 40, 0);
const event = (over: Partial<HostCrashEvent> = {}): HostCrashEvent => ({
    id: "Application:9001",
    at: new Date(NOW - 10 * 60_000).toISOString(),
    kind: "gpu-reset",
    code: "LiveKernelEvent 141",
    ...over,
});
const row = (over: Partial<HostCrashRow> = {}): HostCrashRow => ({ ...event(), host: "rog", heardAt: new Date(NOW).toISOString(), ...over });
const gpu = GpuSettingsSchema.parse({});

test("a door's heartbeat answers with its crashes; an older agent or an answer that does not parse has none", () => {
    expect(crashesOf({ at: NOW, answer: { ok: true, crashes: [event()] } })).toEqual([event()]);
    expect(crashesOf({ at: NOW, answer: { ok: true } })).toEqual([]);
    expect(crashesOf({ at: NOW, answer: { ok: true, crashes: [{ id: 1 }] } })).toEqual([]);
    expect(crashesOf(undefined)).toEqual([]);
});

// The Windows side speaks for a sandbox running in that PC's WSL distro.
test("the computer running the sandbox is heard through its own door and its Windows side", () => {
    expect(selfDoors("rog::wsl:archlinux")).toEqual(["rog::wsl:archlinux", "rog"]);
    expect(selfDoors("rog")).toEqual(["rog"]);
});

test("an event is new once per machine, whichever door or beat repeats it", () => {
    const kept = [row({ id: "System:1" }), row({ id: "System:2", host: "omen" })];
    const fresh = unheard(kept, "rog", [event({ id: "System:1" }), event({ id: "System:2" }), event({ id: "System:2" })]);
    expect(fresh.map((one) => one.id)).toEqual(["System:2"]);
});

const hold: GpuHold = { names: ["chrome"], span: { from: "2026-11-02T19:25:00.000Z", to: "2026-11-02T19:31:00.000Z", held: ["chrome"], on: [] }, down: false };
const always = (): GpuHold => hold;

test("a fresh GPU reset this sandbox had the GPU for pauses GPU work; a host crash alone, a stale reset or a pause already standing does not", () => {
    const newer = event({ id: "System:7", code: "Display 4101", at: new Date(NOW - 60_000).toISOString() });
    expect(resetToPause([event(), newer, event({ id: "System:8", kind: "host-crash", code: "Kernel-Power 41" })], gpu, NOW, always)).toEqual({ event: newer, hold });
    expect(resetToPause([event({ kind: "host-crash", code: "Kernel-Power 41" })], gpu, NOW, always)).toBeUndefined();
    expect(resetToPause([event({ at: new Date(NOW - HOST_CRASH_LOOKBACK_MS - 1).toISOString() })], gpu, NOW, always)).toBeUndefined();
    expect(resetToPause([event()], { ...gpu, pausedFor: "earlier" }, NOW, always)).toBeUndefined();
});

// 2026-12-21: rog's GPU reset while it slept, nothing of any sandbox's on it, and every sandbox there paused.
test("a reset with nothing of this sandbox's on the GPU pauses nothing; the newest one it had the GPU for does", () => {
    const newer = event({ id: "System:7", at: new Date(NOW - 60_000).toISOString() });
    expect(resetToPause([event(), newer], gpu, NOW, () => undefined)).toBeUndefined();
    expect(resetToPause([event(), newer], gpu, NOW, (one) => (one.id === event().id ? hold : undefined))).toEqual({ event: event(), hold });
});

test("the pause names the machine, the time, Windows' code and what in this sandbox had the GPU", () => {
    expect(pauseReason("rog", event({ detail: "Event Name: LiveKernelEvent" }), hold)).toBe(
        `rog reported a GPU reset at ${event().at} (LiveKernelEvent 141: Event Name: LiveKernelEvent) while chrome in this sandbox had the GPU. A GPU hang can freeze or power off that computer, so gpu-run is paused until you look.`,
    );
    const down = { ...hold, names: ["a", "b", "c", "d"], down: true };
    expect(pauseReason("rog", event(), down)).toBe(
        `rog reported a GPU reset at ${event().at} (LiveKernelEvent 141); this sandbox went down at 2026-11-02T19:31:00.000Z while a, b, c and 1 more in this sandbox had the GPU. A GPU hang can freeze or power off that computer, so gpu-run is paused until you look.`,
    );
});

test("the pause fits the setting's bound however long Windows' words are", () => {
    const long = pauseReason("a-very-long-machine-card-name", event({ code: "x".repeat(80), detail: "y".repeat(400) }), { ...hold, names: ["n".repeat(15), "m".repeat(15), "o".repeat(15), "p"] });
    expect(GpuSettingsSchema.safeParse({ pausedFor: long }).success).toBe(true);
    expect(long).toContain("in this sandbox had the GPU.");
});

test("a pause from before who had the GPU was known is lifted in a sandbox with no GPU, and no other", () => {
    const old = { ...gpu, pausedFor: `rog reported a GPU reset at ${event().at} (LiveKernelEvent 141). A GPU hang can freeze or power off that computer, so gpu-run is paused until you look.` };
    expect(liftsUnheldPause(old, false)).toBe(true);
    expect(liftsUnheldPause(old, true)).toBe(false);
    expect(liftsUnheldPause({ ...gpu, pausedFor: pauseReason("rog", event(), hold) }, false)).toBe(false);
    expect(liftsUnheldPause({ ...gpu, pausedFor: "paused by hand" }, false)).toBe(false);
    expect(liftsUnheldPause(gpu, false)).toBe(false);
});

test("rows another build wrote are read line by line, skipping what does not parse", () => {
    expect(parseCrashRows(`${JSON.stringify(row())}\nnot json\n{"id":"x"}\n\n`)).toEqual([row()]);
});
