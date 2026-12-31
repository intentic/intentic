import { faultCase, FILE_READ, readableFile, readyBox, sleep, wentOn } from "../case.js";

const LIMIT = 700;
const LOOP = `#!/bin/bash
echo $$ > /sys/fs/cgroup/workload/cgroup.procs
while :; do sleep 600 & done
`;
// One a second and some, for as long as a route has to be watched.
const SEARCHES = 8;
const FULL_WITHIN_MS = 60_000;

export const forkLoop = faultCase({
    name: "fork-loop",
    breaks: `an agent's script forks without end, in a sandbox allowed ${String(LIMIT)} processes`,
    checks: {
        starts: {
            expect: "the daemon can still start a process (a search runs)",
            today: "fails",
            because: "agents' work has no process limit of its own below the container's, so it leaves the daemon none",
        },
        serves: { expect: "files stay readable", today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "fork-loop", { flags: [`--pids-limit=${String(LIMIT)}`] });
        const { hand } = box;
        await readableFile(box);
        const search = (): Promise<{ status: number; body: string }> => hand.ask({ path: "/workspace/search?query=still%20here", timeoutMs: 15_000 });
        const healthy = await search();
        if (healthy.status !== 200) {
            throw new Error(`a healthy sandbox did not search its files: ${String(healthy.status)} ${healthy.body.slice(0, 200)}`);
        }
        await hand.write("/faults/fork.sh", LOOP, 0o755);
        await box.launch("bash /faults/fork.sh 2> /dev/null");
        // At its limit once two looks a second apart see no more of them: the container's, or a lower one of the workload's.
        let count = 0;
        for (const from = Date.now(); ;) {
            await sleep(1_000);
            const now = (await hand.processes()).filter(({ args }) => args === "sleep 600").length;
            if (now > 50 && now === count) {
                break;
            }
            count = now;
            if (Date.now() - from > FULL_WITHIN_MS) {
                throw new Error(`the loop never met a limit (${String(count)} processes)`);
            }
        }
        await hand.watch("files", { path: FILE_READ, timeoutMs: 1_000 });
        const searches = [];
        for (let tries = 0; tries < SEARCHES; tries += 1) {
            searches.push(await search());
            await sleep(1_000);
        }
        const worked = searches.filter(({ status }) => status === 200).length;
        return {
            starts: {
                held: worked === searches.length,
                saw: `${String(worked)} of ${String(searches.length)} searches ran, beside ${String(count)} of the loop's`,
                figures: { count },
            },
            serves: wentOn(await hand.watched("files")),
        };
    },
});
