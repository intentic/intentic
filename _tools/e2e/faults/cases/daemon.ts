import { gapsIn, sameProcess } from "@intentic/testing/sandbox-box";
import { answered, faultCase, FILE_READ, ownersServer, readableFile, readyBox, seconds, sleep, wentOn } from "../case.js";

const FROZEN_MS = 20_000;
const RECOVERS_WITHIN_MS = 5_000;
const READY_WITHIN_MS = 20_000;
// One read a busy machine was slow over, and well under what a new daemon takes.
const NOTICED_MS = 2_000;

const FILES_ARE_THE_DAEMONS = "the daemon itself reads every file it serves";

export const daemonFrozen = faultCase({
    name: "daemon-frozen",
    breaks: `the daemon stands still for ${seconds(FROZEN_MS)}`,
    checks: {
        vitals: { expect: "netd goes on answering for the sandbox", today: "holds" },
        programs: { expect: "a server in the owner's terminal goes on serving", today: "holds" },
        files: { expect: "files stay readable", today: "fails", because: FILES_ARE_THE_DAEMONS, holdsWith: ["filesd"] },
        recovers: { expect: `the same daemon answers again within ${seconds(RECOVERS_WITHIN_MS)} of moving`, today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "daemon-frozen");
        const { hand } = box;
        const { url } = await ownersServer(box, 4555);
        await readableFile(box);
        const daemon = await box.daemon();
        await hand.signal(daemon.pid, "SIGSTOP");
        await Promise.all([
            hand.watch("vitals", { path: "/system/vitals", timeoutMs: 1_000 }),
            hand.watch("server", { url, timeoutMs: 1_000 }),
            hand.watch("files", { path: FILE_READ, timeoutMs: 1_000 }),
        ]);
        await sleep(FROZEN_MS);
        const [vitals, server, files] = await Promise.all([hand.watched("vitals"), hand.watched("server"), hand.watched("files")]);
        const movedAt = await hand.signal(daemon.pid, "SIGCONT");
        const health = await hand.ask({ path: "/health", timeoutMs: 30_000 });
        const recoveredMs = health.at + health.ms - movedAt;
        const same = sameProcess(daemon, await box.daemon());
        return {
            vitals: wentOn(vitals),
            programs: wentOn(server),
            files: wentOn(files),
            recovers: {
                held: health.status === 200 && same && recoveredMs <= RECOVERS_WITHIN_MS,
                saw: `${same ? "the same process" : "a new process"}, after ${String(recoveredMs)} ms`,
                figures: { recoveredMs },
            },
        };
    },
});

export const daemonKilled = faultCase({
    name: "daemon-killed",
    breaks: "the daemon is killed",
    alone: true,
    checks: {
        ready: { expect: `it is ready again within ${seconds(READY_WITHIN_MS)}`, today: "holds" },
        programs: { expect: "a server in the owner's terminal goes on serving", today: "holds" },
        files: {
            expect: `no read of a file waits longer than ${seconds(NOTICED_MS)}`,
            today: "fails",
            because: FILES_ARE_THE_DAEMONS,
            holdsWith: ["filesd"],
        },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "daemon-killed");
        const { hand } = box;
        const { url } = await ownersServer(box, 4555);
        await readableFile(box);
        await Promise.all([
            hand.watch("server", { url, timeoutMs: 1_000, everyMs: 100 }),
            hand.watch("files", { path: FILE_READ, timeoutMs: 1_000, everyMs: 100 }),
        ]);
        await sleep(1_000);
        const killedAt = await hand.signal((await box.daemon()).pid, "SIGKILL");
        const ready = await box.untilReady({ after: killedAt });
        await sleep(3_000);
        const server = await hand.watched("server");
        const files = gapsIn(await hand.watched("files"), answered);
        const readyMs = ready.at - killedAt;
        return {
            ready: { held: readyMs <= READY_WITHIN_MS, saw: `after ${seconds(readyMs)}`, figures: { readyMs } },
            programs: wentOn(server),
            files: { held: files.longestMs <= NOTICED_MS, saw: `${seconds(files.longestMs)} without one`, figures: { filesGapMs: files.longestMs } },
        };
    },
});
