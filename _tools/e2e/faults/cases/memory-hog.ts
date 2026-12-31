import type { Box, Check, RunningProcess } from "@intentic/testing/sandbox-box";
import { atRest, faultCase, type FaultCase, goneFrom, ownersServer, readyBox, seconds, sleep, wentOn } from "../case.js";
import type { RebuiltPart } from "../parts.js";

// Fills memory 64 MB at a time until the kernel ends it.
const HOG = `const held = []; for (;;) { held.push(Buffer.alloc(64 << 20, 1)); }\n`;
// How sooner than the daemon the kernel ends an agent's command: OOM_SCORE.command, _sandbox/sandbox/src/workload/workload-class.ts.
const COMMAND_RANK = 600;
// Half of an owner's least: the rest of the machine pays for what the hog takes.
const SMALL = ["--memory=2g", "--memory-swap=2560m"];
const ENDS_WITHIN_MS = 90_000;

/** How many processes the kernel has ended for memory in the part of the sandbox everything but the daemon runs in. */
const endedByKernel = async (box: Box): Promise<number> =>
    Number(/^oom_kill (\d+)$/mu.exec((await box.hand.read("/sys/fs/cgroup/workload/memory.events")) ?? "")?.[1] ?? Number.NaN);

const hog = (name: string, breaks: string, launch: string, only: Check<RebuiltPart>): FaultCase =>
    faultCase({
        name,
        breaks,
        checks: { only, daemon: { expect: "the daemon goes on answering", today: "holds" } },
        run: async (bench) => {
            const box = await readyBox(bench, name, { flags: SMALL });
            const { hand } = box;
            await ownersServer(box, 4555);
            // The daemon has a tmux client wait for the next session, so the hog's own start ends that one.
            const before = (await atRest(box)).filter((one) => one.name !== "tmux: client");
            const endedBefore = await endedByKernel(box);
            await hand.write("/faults/hog.cjs", HOG);
            await hand.watch("health", { path: "/health", timeoutMs: 2_000 });
            await box.launch(launch);
            const isHog = ({ args }: RunningProcess): boolean => args.includes("/faults/hog.cjs");
            const from = Date.now();
            let seen = false;
            for (;;) {
                const running = (await hand.processes()).some(isHog);
                if (seen && !running) {
                    break;
                }
                seen ||= running;
                if (Date.now() - from > ENDS_WITHIN_MS) {
                    throw new Error(seen ? "the hog was never ended, so memory never ran out" : "the hog never started");
                }
                await sleep(250);
            }
            const lost = (await goneFrom(box, before)).map((one) =>
                one.name.startsWith("node") ? (/[^/ ]+\.[cm]?js/u.exec(one.args)?.[0] ?? one.args) : one.name,
            );
            const ended = (await endedByKernel(box)) - endedBefore;
            return {
                only: {
                    held: lost.length === 0,
                    saw:
                        lost.length === 0
                            ? `ended after ${seconds(Date.now() - from)}, alone`
                            : `the kernel ended ${String(ended)}; gone: ${lost.join(", ")}`,
                    figures: { ended },
                },
                daemon: wentOn(await hand.watched("health")),
            };
        },
    });

const IN_WORKLOAD = "echo $$ > /sys/fs/cgroup/workload/cgroup.procs";
const WORKERS = 8;

export const MEMORY_CASES: readonly FaultCase[] = [
    hog(
        "memory-hog",
        "an agent's command takes all the memory there is",
        `${IN_WORKLOAD}; echo ${String(COMMAND_RANK)} > /proc/$$/oom_score_adj; exec nice -n 19 node /faults/hog.cjs`,
        { expect: "nothing else is ended for it", today: "holds" },
    ),
    hog(
        "memory-hog-terminal",
        `a build of ${String(WORKERS)} processes in the owner's terminal takes all the memory there is`,
        `tmux new-session -d -s hog 'for worker in $(seq ${String(WORKERS)}); do node /faults/hog.cjs & done; wait'`,
        {
            expect: "nothing else is ended for it",
            today: "fails",
            because:
                "a program in a terminal ranks with the daemon (0) and the sandbox's helpers above it (500), so while each of its processes holds under half the memory the kernel ends the extensions and the model translator first",
        },
    ),
];
