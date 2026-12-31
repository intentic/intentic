import type { Box } from "@intentic/testing/sandbox-box";
import { faultCase, readyBox, seconds, sleep } from "../case.js";

export const startEngine = async (box: Box): Promise<void> => {
    const { status, body } = await box.hand.ask({
        method: "POST",
        path: "/capabilities",
        body: { id: "docker", kind: "docker", config: {} },
        timeoutMs: 60_000,
    });
    if (status !== 200 || !(await engineAnswers(box))) {
        throw new Error(`the sandbox's Docker Engine did not start, so there is none to lose: ${String(status)} ${body.slice(-400)}`);
    }
};

export const engineAnswers = (box: Box): Promise<boolean> =>
    box.exec("docker info --format '{{.ServerVersion}}'").then(
        (version) => /^\d/u.test(version),
        () => false,
    );

const BACK_WITHIN_MS = 60_000;

/** How long until the engine answered; undefined when it did not in time. */
const engineBack = async (box: Box): Promise<number | undefined> => {
    for (const from = Date.now(); Date.now() - from < BACK_WITHIN_MS; await sleep(500)) {
        if (await engineAnswers(box)) {
            return Date.now() - from;
        }
    }
    return undefined;
};

const back = (ms: number | undefined): { readonly held: boolean; readonly saw: string } => ({
    held: ms !== undefined,
    saw: ms === undefined ? "it never answered" : `it answered after ${seconds(ms)}`,
});

// The files /run holds outlive a container that is restarted rather than made anew (an update that changes netd, a wake from
// sleep, a crash), and pids start over. The first pid is always taken, so the file that names it is the worst one there is.
export const engineKilled = faultCase({
    name: "engine-killed",
    breaks: "the sandbox's Docker Engine is killed, then the container is restarted with a pid file that names another program",
    checks: {
        again: { expect: `the engine answers again within ${seconds(BACK_WITHIN_MS)}, by itself`, today: "holds" },
        restarted: { expect: `and within ${seconds(BACK_WITHIN_MS)} of the restarted sandbox being ready`, today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "engine-killed", { flags: ["--privileged"] });
        await startEngine(box);
        await box.exec("pkill -KILL -x dockerd");
        const again = back(await engineBack(box));
        await box.exec("pkill -KILL -x dockerd; echo 1 > /run/docker.pid");
        await box.restart();
        await box.untilReady();
        return { again, restarted: back(await engineBack(box)) };
    },
});
