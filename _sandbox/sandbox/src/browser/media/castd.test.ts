import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { castdBinary, castdDroppedAt, castSessionOf, configureCastd, dropCastdViewers, ensureCastd, IMAGE_CASTD, stopCastd } from "./castd.js";
import { castControl } from "./castd-control.js";
import { castdArgs, CastdProcess, type CastdSpec } from "./castd-process.js";
import { answering, castAnswer, type FakeCastd, fakeCastd, GEOMETRY_SCREEN } from "./castd.testing.js";

// castd's lifecycle against a fake spawner: started, adopted after a daemon restart, started again when it dies and
// stopped with its display. The real binary is the integration suite's (castd.integration.test.ts).

const SCREEN: CastdSpec = { key: "_own", display: ":99", framing: { kind: "screen" }, maxSize: { width: 3840, height: 2400 } };
const CROP: CastdSpec = { key: "agent@example.com", display: ":100", framing: { kind: "crop", rect: { x: 1280, y: 720, width: 1280, height: 880 } } };
const PID_FILE = "/fake/cast/cast-_own.pid";
// Past the first step of the restart ladder (0.5-1 s).
const RESTARTED_MS = 1_500;

const serving = (fake: FakeCastd, spec: CastdSpec = SCREEN): CastdProcess => new CastdProcess(spec, castSessionOf(spec.key), fake.deps);
// The castds of `fake` still running, by the argument that says what they frame.
const alive = (fake: FakeCastd): string[] => fake.children.filter((child) => fake.live.has(child.pid)).map((child) => child.args.join(" "));

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

test.each<[string, NodeJS.ProcessEnv, string[], string | undefined]>([
    ["INTENTIC_CASTD names it", { INTENTIC_CASTD: "/custom/castd" }, ["/custom/castd", IMAGE_CASTD], "/custom/castd"],
    ["an empty one turns castd off", { INTENTIC_CASTD: "" }, [IMAGE_CASTD], undefined],
    ["a named one that is missing is none", { INTENTIC_CASTD: "/missing/castd" }, [IMAGE_CASTD], undefined],
    ["else the image's", {}, [IMAGE_CASTD], IMAGE_CASTD],
    ["else none", {}, [], undefined],
])("which castd runs: %s", (_case, env, present, expected) => {
    expect(castdBinary(env, (path) => present.includes(path))).toBe(expected);
});

test("a display's key becomes a name the media path takes, distinct for each key", () => {
    expect(castSessionOf("_own")).toBe("cast-_own");
    const name = castSessionOf("someone@example.com");
    expect(name).toMatch(/^cast-someone_example_com-[0-9a-f]{8}$/u);
    expect(castSessionOf("someone@example.org")).not.toBe(name);
    expect(castSessionOf(`${"x".repeat(80)}@example.com`)).toMatch(/^[A-Za-z0-9_-]{1,64}$/u);
});

test("castd's arguments, as its own parser reads them", () => {
    expect(castdArgs(SCREEN, "cast-_own", "/s", "/k", { recordDir: "/recordings", notBefore: 1_800_000_000_000.4 }).join(" ")).toBe(
        "--session cast-_own --key-file /k --display :99 --socket /s --record-dir /recordings --not-before 1800000000000 --max-size 3840x2400",
    );
    expect(castdArgs({ ...CROP, audio: { source: "x100.monitor", server: "unix:/pulse.sock" } }, "cast-a", "/s", "/k", { notBefore: 0 }).join(" ")).toBe(
        "--session cast-a --key-file /k --display :100 --socket /s --crop 1280,720,1280,880 --audio-source x100.monitor",
    );
});

describe("CastdProcess", () => {
    test("starts castd on its display, again when it dies on its own, and never once stopped", async () => {
        const fake = fakeCastd();
        answering(fake);
        const castd = serving(fake);
        const started: number[] = [];
        castd.onStarted((generation) => started.push(generation));
        expect(await castd.ready()).toBe(true);
        expect(fake.children[0]?.env["DISPLAY"]).toBe(":99");
        expect(fake.pidFiles.get(PID_FILE)).toBe(fake.children[0]?.pid);
        fake.children[0]?.exit(101);
        await advanceTimersByTimeAsync(RESTARTED_MS);
        expect(started).toEqual([1, 2]);
        castd.stop();
        expect(fake.kills).toEqual([{ pid: fake.children[1]?.pid ?? -1, signal: "SIGTERM" }]);
        // The exit the SIGTERM caused is no death to restart from.
        await advanceTimersByTimeAsync(60_000);
        expect(fake.children).toHaveLength(2);
    });

    test("one that answers and dies at once, over and over, is started less and less often", async () => {
        // The middle of each wait's range: left to chance, a run of short waits starts it a dozen times.
        const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
        const fake = fakeCastd();
        answering(fake);
        const castd = serving(fake);
        await castd.ready();
        castd.onStarted(() => fake.children.at(-1)?.exit(101));
        fake.children[0]?.exit(101);
        await advanceTimersByTimeAsync(60_000);
        // At the first step every time it would be sixty or more.
        expect(fake.children.length).toBeLessThan(12);
        castd.stop();
        random.mockRestore();
    });

    test("one whose display is gone is left down", async () => {
        const fake = fakeCastd({ displayUp: async () => false });
        answering(fake);
        const castd = serving(fake);
        await castd.ready();
        fake.children[0]?.exit(1);
        await advanceTimersByTimeAsync(60_000);
        expect(fake.children).toHaveLength(1);
        castd.stop();
    });

    test("one that never answers within the start budget is killed, which counts as a death", async () => {
        const fake = fakeCastd();
        const castd = serving(fake);
        await advanceTimersByTimeAsync(fake.deps.startMs);
        expect(await castd.ready()).toBe(false);
        expect(fake.children[0]?.signals).toEqual(["SIGKILL"]);
        // Answering now: the start after the backoff is the one that holds.
        answering(fake);
        await advanceTimersByTimeAsync(RESTARTED_MS);
        expect(fake.children).toHaveLength(2);
        expect(await castd.ready()).toBe(true);
        castd.stop();
    });

    test("an earlier daemon's castd, still serving framed as asked, is adopted rather than started again", async () => {
        const fake = fakeCastd();
        answering(fake);
        fake.live.set(777, "cast-_own");
        fake.pidFiles.set(PID_FILE, 777);
        const castd = serving(fake);
        expect(await castd.ready()).toBe(true);
        expect(fake.children).toHaveLength(0);
        castd.stop();
        expect(fake.kills).toEqual([{ pid: 777, signal: "SIGTERM" }]);
        expect(fake.pidFiles.has(PID_FILE)).toBe(false);
    });

    test("one framed the other way is ended and a fresh one started", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY_SCREEN);
        fake.live.set(778, castSessionOf(CROP.key));
        fake.pidFiles.set(`/fake/cast/${castSessionOf(CROP.key)}.pid`, 778);
        const castd = serving(fake, CROP);
        expect(await castd.ready()).toBe(true);
        expect(fake.live.has(778)).toBe(false);
        expect(alive(fake)).toEqual([expect.stringContaining("--crop 1280,720,1280,880")]);
        castd.stop();
    });

    test("an earlier daemon's castd that answers only after the stop is ended, not adopted and left running", async () => {
        const fake = fakeCastd();
        answering(fake);
        fake.live.set(779, "cast-_own");
        fake.pidFiles.set(PID_FILE, 779);
        const castd = serving(fake);
        // Its display went while the health check was out.
        castd.stop();
        await castd.ready();
        expect(fake.live.has(779)).toBe(false);
        expect(fake.children).toHaveLength(0);
    });
});

describe("a crop moved", () => {
    const cropped = async (): Promise<{ readonly fake: FakeCastd; readonly castd: CastdProcess }> => {
        const fake = fakeCastd();
        answering(fake, { ...GEOMETRY_SCREEN, crop: { x: 1280, y: 720, w: 1280, h: 880 }, resizable: false });
        const castd = serving(fake, CROP);
        await castd.ready();
        return { fake, castd };
    };

    test("goes live where castd can, and starts castd again on the new rectangle where it cannot", async () => {
        const { fake, castd } = await cropped();
        fake.answers.set("POST /crop", castAnswer(200, `{"ok":true}`));
        await castd.moveCrop({ x: 1000, y: 600, width: 1560, height: 1000 });
        expect(fake.asked.at(-1)).toEqual({ method: "POST", path: "/crop?x=1000&y=600&w=1560&h=1000" });
        expect(fake.children).toHaveLength(1);
        fake.answers.delete("POST /crop");
        // Two at once: one castd is left, on the latest rectangle, and no orphan beside it.
        await Promise.all([castd.moveCrop({ x: 0, y: 0, width: 800, height: 600 }), castd.moveCrop({ x: 10, y: 10, width: 900, height: 700 })]);
        expect(alive(fake)).toEqual([expect.stringContaining("--crop 10,10,900,700")]);
        castd.stop();
    });

    test("while a dead castd waits to be started again leaves one castd, not the restart's beside it", async () => {
        const { fake, castd } = await cropped();
        fake.children[0]?.exit(101);
        await castd.moveCrop({ x: 0, y: 0, width: 800, height: 600 });
        await advanceTimersByTimeAsync(60_000);
        expect(alive(fake)).toEqual([expect.stringContaining("--crop 0,0,800,600")]);
        castd.stop();
    });

    test("never makes a crop of a castd serving its whole screen, which would start it again under its viewers", async () => {
        const fake = fakeCastd();
        answering(fake);
        const castd = serving(fake);
        await castd.ready();
        await castd.moveCrop({ x: 0, y: 0, width: 800, height: 600 });
        expect(castd.framing()).toEqual({ kind: "screen" });
        expect(fake.children).toHaveLength(1);
        castd.stop();
    });
});

test("a pin, an unpin and a crop wait past castd's own 3 s for the new size, so a slow resize is not read as no castd", async () => {
    const timeouts = new Map<string, number | undefined>();
    const control = castControl("/s", async (_socket, method, path, timeoutMs) => {
        timeouts.set(`${method} ${path.split("?")[0] ?? ""}`, timeoutMs);
        return castAnswer(200, `{"ok":true}`);
    });
    await control.pin({ width: 390, height: 844, scale: 3 });
    await control.unpin();
    await control.crop({ x: 0, y: 0, width: 800, height: 600 });
    for (const route of ["POST /pin", "POST /unpin", "POST /crop"]) {
        expect(timeouts.get(route)).toBeGreaterThan(3_000);
    }
});

test("dropping the viewers asks every running castd to end its viewers' sockets, and a castd started after it refuses the older tokens too", async () => {
    const fake = fakeCastd();
    answering(fake);
    fake.answers.set("POST /viewers/drop", castAnswer(200, `{"ok":true,"dropped":2}`));
    configureCastd({ ...fake.deps, droppedAt: castdDroppedAt });
    const own = ensureCastd({ ...SCREEN, key: "drop-own" });
    const agent = ensureCastd({ ...CROP, key: "drop-agent" });
    await Promise.all([own?.ready(), agent?.ready()]);
    expect(await dropCastdViewers("access revoked", 1_800_000_000_000)).toBe(4);
    expect(fake.asked.filter((asked) => asked.path === "/viewers/drop?reason=access+revoked")).toHaveLength(2);
    stopCastd("drop-own");
    // Started after the drop: it refuses what was handed out before it, as the running ones now do.
    const after = ensureCastd({ ...SCREEN, key: "drop-own" });
    await after?.ready();
    expect(fake.children.at(-1)?.args).toEqual(expect.arrayContaining(["--not-before", "1800000000001"]));
    stopCastd("drop-own");
    stopCastd("drop-agent");
});

test("a key whose display changed gets a castd on its new display, never the one serving the old number", async () => {
    const fake = fakeCastd();
    answering(fake);
    configureCastd(fake.deps);
    const spec: CastdSpec = { ...SCREEN, key: "display-moved" };
    const first = ensureCastd(spec);
    await first?.ready();
    const second = ensureCastd({ ...spec, display: ":120" });
    expect(second).not.toBe(first);
    await second?.ready();
    expect(fake.children.at(-1)?.args).toContain(":120");
    expect(fake.live.has(fake.children[0]?.pid ?? -1)).toBe(false);
    stopCastd(spec.key);
});
