import { activityCell } from "../../../seams/gates/activity.js";
import { probeFileWatch, type SpentWatches, startFileWatchCheck } from "./file-watch-limit.js";

const checkOn = async (answers: (string | undefined)[], limit = "128\n"): Promise<{ readonly told: SpentWatches[]; readonly warned: unknown[] }> => {
    const told: SpentWatches[] = [];
    const warned: unknown[] = [];
    const looks = answers.length;
    const check = startFileWatchCheck({
        tell: async (spent) => void told.push(spent),
        logger: { warn: (...said: unknown[]) => void warned.push(said) },
        busy: activityCell(true),
        probe: async () => answers.shift(),
        read: async () => limit,
    });
    // the first look is the start's own.
    for (let look = 1; look < looks; look += 1) {
        await check.look();
    }
    await Promise.resolve();
    check.stop();
    return { told, warned };
};

test("a computer with watches left says nothing", async () => {
    expect(await checkOn([undefined, undefined])).toEqual({ told: [], warned: [] });
});

test("one that ran out is said once with its limit and the command that raises it, and again after it had some", async () => {
    const { told } = await checkOn(["EMFILE", "EMFILE", undefined, "EMFILE", "ENOSPC"]);
    expect(told.map(({ limit, allowed }) => [limit, allowed])).toEqual([
        ["fs.inotify.max_user_instances", 128],
        ["fs.inotify.max_user_instances", 128],
        ["fs.inotify.max_user_watches", 128],
    ]);
    expect(told[0]?.said).toContain("sudo sysctl -w fs.inotify.max_user_instances=8192");
    expect(told[0]?.said).toContain("its limit of 128 programs watching files");
});

test("a refusal that is no shortage, or a limit that does not read, invents nothing", async () => {
    expect((await checkOn(["EACCES", "EACCES"])).told).toEqual([]);
    const { told } = await checkOn(["ENOSPC", "ENOSPC"], "");
    expect(told).toHaveLength(1);
    expect(told[0]?.allowed).toBeUndefined();
    expect(told[0]?.said).toContain("its limit for watched files");
});

test("a daemon at rest never looks, and one that turns busy again within ten minutes does not look twice", async () => {
    let looks = 0;
    let now = 0;
    const busy = activityCell();
    const check = startFileWatchCheck({
        tell: async () => undefined,
        logger: { warn: () => undefined },
        busy,
        now: () => now,
        probe: async () => {
            looks += 1;
            return undefined;
        },
    });
    expect(looks).toBe(0);
    busy.set(true);
    busy.set(false);
    busy.set(true);
    expect(looks).toBe(1);
    busy.set(false);
    now = 11 * 60_000;
    busy.set(true);
    expect(looks).toBe(2);
    check.stop();
});

test("the look opens a watch of its own and leaves none behind", async () => {
    expect(await probeFileWatch()).toBeUndefined();
});
