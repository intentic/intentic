import { type Box, isDaemon, isNetd } from "@intentic/testing/sandbox-box";
import { faultCase, FILE_READ, goneFrom, ownersServer, readableFile, readyBox, seconds, sleep, WATCHED_MS, wentOn } from "../case.js";

const TERMINAL_WITHIN_MS = 15_000;

const startEngine = async (box: Box): Promise<void> => {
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

const engineAnswers = (box: Box): Promise<boolean> =>
    box.exec("docker info --format '{{.ServerVersion}}'").then(
        (version) => /^\d/u.test(version),
        () => false,
    );

export const tmuxKilled = faultCase({
    name: "tmux-killed",
    breaks: "the tmux server is killed while Docker runs in the sandbox, and every terminal and dev server with it",
    checks: {
        engine: { expect: "the Docker Engine goes on", today: "holds" },
        daemon: { expect: "the daemon goes on serving files", today: "holds" },
        terminal: { expect: `a new terminal opens within ${seconds(TERMINAL_WITHIN_MS)}`, today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "tmux-killed", { flags: ["--privileged"] });
        const { hand } = box;
        await startEngine(box);
        await ownersServer(box, 4555);
        await readableFile(box);
        const kept = (await hand.processes()).filter((one) => isDaemon(one) || isNetd(one) || one.name === "dockerd");
        const server = (await hand.processes()).find(({ name }) => name === "tmux: server");
        if (server === undefined) {
            throw new Error("no tmux server runs, so there is none to kill");
        }
        await hand.watch("files", { path: FILE_READ, timeoutMs: 1_000 });
        await hand.signal(server.pid, "SIGKILL");
        const terminal = await hand.terminal("after-tmux", TERMINAL_WITHIN_MS);
        await sleep(WATCHED_MS);
        const files = wentOn(await hand.watched("files"));
        const gone = await goneFrom(box, kept);
        const answers = await engineAnswers(box);
        return {
            engine: {
                held: answers && !gone.some(({ name }) => name === "dockerd"),
                saw: answers ? "the same dockerd, answering" : "dockerd does not answer",
            },
            daemon: {
                held: files.held && gone.length === 0,
                saw: gone.length === 0 ? files.saw : `ended: ${gone.map(({ name }) => name).join(", ")}`,
            },
            terminal: { held: terminal.opened, saw: terminal.opened ? "it opened and ran a command" : (terminal.why ?? "it did not open") },
        };
    },
});
