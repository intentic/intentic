import { type Box, isDaemon, isNetd, type RunningProcess, sameProcess } from "@intentic/testing/sandbox-box";
import {
    answered,
    faultCase,
    FILE_READ,
    goneFrom,
    ownersServer,
    readableFile,
    readyBox,
    seconds,
    sleep,
    toldOwner,
    WATCHED_MS,
    wentOn,
} from "../case.js";

// The sandbox keeps the owner's terminals and dev servers on tmux's own server and agents' commands on one of their own
// (_sandbox/sandbox/src/terminal/servers/tmux-servers.ts).
const AGENTS_TMUX = "intentic-agents";

const TERMINAL_WITHIN_MS = 15_000;
const AGAIN_WITHIN_MS = 5_000;
// The daemon reads which sessions there are this long after tmux says one came, and names the ones that went from that.
const LISTED_AFTER_MS = 7_000;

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

const COMMAND = "sleep 901";
const isCommand = ({ args }: RunningProcess): boolean => args === COMMAND;

/** A command that runs where bin/tmux-run opens an agent's. */
const agentsCommand = (box: Box): Promise<string> => box.exec(`tmux -L ${AGENTS_TMUX} new-session -d -s agent-faults ${COMMAND}`);

const serverOf = async (box: Box, whose: "owner" | "agents"): Promise<RunningProcess | undefined> =>
    (await box.hand.processes()).find(({ name, args }) => name === "tmux: server" && args.includes(AGENTS_TMUX) === (whose === "agents"));

/** Kills the server, and how long until another stood in its place; undefined when none did. */
const killServer = async (box: Box, whose: "owner" | "agents"): Promise<number | undefined> => {
    const server = await serverOf(box, whose);
    if (server === undefined) {
        throw new Error(`no tmux server runs for ${whose === "owner" ? "the owner's terminals" : "agents' commands"}, so there is none to kill`);
    }
    await box.hand.signal(server.pid, "SIGKILL");
    for (const from = Date.now(); Date.now() - from < AGAIN_WITHIN_MS; await sleep(100)) {
        const now = await serverOf(box, whose);
        if (now !== undefined && !sameProcess(now, server)) {
            return Date.now() - from;
        }
    }
    return undefined;
};

const again = (ms: number | undefined): { readonly held: boolean; readonly saw: string } => ({
    held: ms !== undefined,
    saw: ms === undefined ? "none came" : `one stood after ${seconds(ms)}`,
});

export const tmuxKilled = faultCase({
    name: "tmux-killed",
    breaks: "the owner's tmux server is killed while Docker runs in the sandbox, and every terminal and dev server with it",
    checks: {
        engine: { expect: "the Docker Engine goes on", today: "holds" },
        daemon: { expect: "the daemon goes on serving files", today: "holds" },
        agents: { expect: "an agent's command goes on", today: "holds" },
        again: { expect: `another server is started within ${seconds(AGAIN_WITHIN_MS)}`, today: "holds" },
        terminal: { expect: `a new terminal opens within ${seconds(TERMINAL_WITHIN_MS)}`, today: "holds" },
        told: { expect: "the owner is told which of theirs went", today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "tmux-killed", { flags: ["--privileged"] });
        const { hand } = box;
        await startEngine(box);
        await ownersServer(box, 4555);
        await agentsCommand(box);
        await readableFile(box);
        await sleep(LISTED_AFTER_MS);
        const kept = (await hand.processes()).filter((one) => isDaemon(one) || isNetd(one) || one.name === "dockerd");
        await hand.watch("files", { path: FILE_READ, timeoutMs: 1_000 });
        const stood = await killServer(box, "owner");
        const terminal = await hand.terminal("after-tmux", TERMINAL_WITHIN_MS);
        await sleep(WATCHED_MS);
        const files = wentOn(await hand.watched("files"));
        const gone = await goneFrom(box, kept);
        const answers = await engineAnswers(box);
        const command = (await hand.processes()).some(isCommand);
        const told = await toldOwner(box, "terminals.lost");
        return {
            engine: {
                held: answers && !gone.some(({ name }) => name === "dockerd"),
                saw: answers ? "the same dockerd, answering" : "dockerd does not answer",
            },
            daemon: {
                held: files.held && gone.length === 0,
                saw: gone.length === 0 ? files.saw : `ended: ${gone.map(({ name }) => name).join(", ")}`,
            },
            agents: { held: command, saw: command ? "it still runs" : "it ended too" },
            again: again(stood),
            terminal: { held: terminal.opened, saw: terminal.opened ? "it opened and ran a command" : (terminal.why ?? "it did not open") },
            told: { held: told?.includes("owners-server") === true, saw: told ?? "nothing in Activity" },
        };
    },
});

export const agentsTmuxKilled = faultCase({
    name: "agents-tmux-killed",
    breaks: "the tmux server agents' commands run on is killed, and every one of them with it",
    checks: {
        owner: { expect: "the owner's dev server goes on", today: "holds" },
        again: { expect: `another server is started within ${seconds(AGAIN_WITHIN_MS)}`, today: "holds" },
        told: { expect: "which sessions went is told", today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "agents-tmux-killed");
        const { hand } = box;
        const { url } = await ownersServer(box, 4555);
        await agentsCommand(box);
        await sleep(LISTED_AFTER_MS);
        await hand.watch("server", { url, timeoutMs: 1_000 });
        const stood = await killServer(box, "agents");
        await sleep(WATCHED_MS);
        const server = wentOn(await hand.watched("server"));
        const up = answered(await hand.ask({ url }));
        const told = await toldOwner(box, "terminals.lost");
        return {
            owner: { held: server.held && up, saw: up ? server.saw : "it does not answer any more" },
            again: again(stood),
            told: { held: told?.includes("agent-faults") === true, saw: told ?? "nothing in Activity" },
        };
    },
});
