import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStatsIn, readStatusesIn, statsThrough } from "./proc-table.js";

let root = "";
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "proc-table-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const line = (pid: number, comm: string, ppid = 1): string =>
    `${pid} (${comm}) S ${ppid} ${pid} ${pid} 34816 ${pid} 4194304 1 2 3 4 ${pid} 7 8 9 20 0 1 0 ${1000 + pid} 1000 ${pid * 2} 18446744073709551615 ${"0 ".repeat(26)}\n`;

const addProcess = async (pid: number, text: string): Promise<void> => {
    await mkdir(join(root, String(pid)));
    await writeFile(join(root, String(pid), "stat"), text);
};

describe("every process's stat in one read of the table", () => {
    // Past two slices of 64, with lines of every length after one another in the one buffer they share.
    test("each process has its own line, whatever the one before it left in the buffer", async () => {
        const pids = Array.from({ length: 150 }, (_, index) => index + 1);
        const comms = new Map(pids.map((pid) => [pid, pid % 3 === 0 ? "a (b) c)" : "x".repeat(1 + (pid % 15))]));
        await Promise.all(pids.map((pid) => addProcess(pid, line(pid, comms.get(pid) ?? ""))));
        const stats = await readStatsIn(root)(pids);
        expect([...stats.keys()]).toEqual(pids);
        for (const pid of pids) {
            expect(stats.get(pid)).toMatchObject({ comm: comms.get(pid), ppid: 1, session: pid, cpuTicks: pid + 7, startTimeTicks: 1000 + pid, rssPages: pid * 2 });
        }
    });

    test("a process that exited since the listing, or whose line is empty, is not in the table", async () => {
        await addProcess(1, line(1, "init", 0));
        await addProcess(2, "");
        expect([...(await readStatsIn(root)([1, 2, 3])).keys()]).toEqual([1]);
    });

    test("a name outside ASCII reads as it does through a text source", async () => {
        const text = line(7, "żółw");
        await addProcess(7, text);
        const through = await statsThrough(async (path) => (path === "/proc/7/stat" ? text : undefined))([7, 8]);
        expect(await readStatsIn(root)([7, 8])).toEqual(through);
        expect(through.get(7)?.comm).toBe("żółw");
    });

    // Two overlapping reads share the buffer; each line is parsed before the next is read into it.
    test("two reads at once do not mix their lines", async () => {
        const pids = Array.from({ length: 200 }, (_, index) => index + 1);
        await Promise.all(pids.map((pid) => addProcess(pid, line(pid, `p${pid}`))));
        const read = readStatsIn(root);
        const [up, down] = await Promise.all([read(pids), read(pids.toReversed())]);
        for (const pid of pids) {
            expect(up?.get(pid)?.comm).toBe(`p${pid}`);
            expect(down?.get(pid)).toEqual(up?.get(pid));
        }
    });
});

describe("every process's status in one read of the table", () => {
    const statusText = (rssKb: number, swapKb: number, threads: number): string =>
        `Name:\tproc\nVmHWM:\t${rssKb + 10} kB\nVmRSS:\t${rssKb} kB\nVmSwap:\t${swapKb} kB\nThreads:\t${threads}\n`;

    test("reads VmRSS, VmSwap, Threads and VmHWM across slices and skips missing or empty entries", async () => {
        const pids = Array.from({ length: 140 }, (_, index) => index + 1);
        await Promise.all(
            pids.map(async (pid) => {
                await mkdir(join(root, String(pid)));
                await writeFile(join(root, String(pid), "status"), pid === 2 ? "" : statusText(pid * 100, pid * 4, (pid % 8) + 1));
            }),
        );
        const statuses = await readStatusesIn(root)([...pids, 999]);
        expect(statuses.has(2)).toBe(false);
        expect(statuses.has(999)).toBe(false);
        expect(statuses.get(1)).toMatchObject({
            rssBytes: 100 * 1024,
            swapBytes: 4 * 1024,
            threads: 2,
            rssHighWaterBytes: 110 * 1024,
        });
        expect(statuses.get(140)).toMatchObject({
            rssBytes: 14_000 * 1024,
            swapBytes: 560 * 1024,
            threads: 5,
            rssHighWaterBytes: 14_010 * 1024,
        });
    });
});
