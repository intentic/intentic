import { faultCase, FILE_READ, readableFile, readyBox, seconds, sleep } from "../case.js";

const BACK_WITHIN_MS = 120_000;

// netd's end is the container's end, by design (netd holds the terminals and the front door), so everything
// running in it goes. What is held here is the way back.
export const netdKilled = faultCase({
    name: "netd-killed",
    breaks: "netd is killed, and the container and everything running in it with it",
    checks: {
        back: { expect: `Docker starts it again and it is ready within ${seconds(BACK_WITHIN_MS)}`, today: "holds" },
        files: { expect: "its files are as they were", today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "netd-killed", { flags: ["--restart=unless-stopped"] });
        await readableFile(box);
        const killedAt = await box.hand.signal((await box.netd()).pid, "SIGKILL");
        while ((await box.state()).restarts === 0) {
            if (Date.now() - killedAt > BACK_WITHIN_MS) {
                return { back: { held: false, saw: "the container was not started again" }, files: { held: false, saw: "nobody to ask" } };
            }
            await sleep(100);
        }
        await box.reach();
        const ready = await box.untilReady({ after: killedAt });
        const read = await box.hand.ask({ path: FILE_READ });
        const backMs = ready.at - killedAt;
        return {
            back: { held: backMs <= BACK_WITHIN_MS, saw: `after ${seconds(backMs)}`, figures: { backMs } },
            files: { held: read.body === "still here\n", saw: `the file reads ${String(read.status)}` },
        };
    },
});
