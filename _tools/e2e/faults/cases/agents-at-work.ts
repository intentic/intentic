import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { Box } from "@intentic/testing/sandbox-box";
import { faultCase, readyBox, seconds, sleep } from "../case.js";

// A turn of Claude Code's, whose model is a fake one inside the sandbox: a command that is under way when the daemon dies,
// another, and a closing word. _sandbox/sandbox/src/e2e/held-agents.e2e.test.ts catches a turn at every other moment.

const MODEL = "_sandbox/sandbox/src/e2e/held-agents-model.testing.ts";
const MODEL_URL = "http://127.0.0.1:4600";
const CONVERSATION = "faults-at-work-aaaa";
const LET_GO = "/faults/go";
// What the first command leaves behind, once it began and once it ended.
const RAN = "/faults/ran";
const CLOSING = "Both ran.";
const SCRIPT = [
    { shell: `echo began >> ${RAN}; while [ ! -e ${LET_GO} ]; do sleep 0.1; done; echo ended >> ${RAN}` },
    { shell: "echo next" },
    { text: CLOSING },
];

const REACHED_WITHIN_MS = 60_000;
// Past the command's start, so what tells the agent it runs is said before the daemon dies.
const UNDER_WAY_MS = 2_000;
const OVER_WITHIN_MS = 90_000;

interface Row {
    readonly role: string;
    readonly text: string;
}

const bundledModel = (): string => {
    const root = repoRoot(import.meta.dirname);
    return execFileSync(process.execPath, ["build", join(root, MODEL), "--target=node", "--conditions=@intentic/src"], {
        cwd: root,
        encoding: "utf8",
    });
};

/** How often the model was asked for each step of the turn. */
const askedOf = async (box: Box): Promise<readonly number[]> => {
    const lines = ((await box.hand.read("/faults/requests.jsonl")) ?? "").split("\n").filter((line) => line !== "");
    // SAFETY: the model writes one `Asked` a line.
    const steps = lines.map((line) => (JSON.parse(line) as { readonly step: number }).step);
    return SCRIPT.map((_step, index) => steps.filter((step) => step === index).length);
};

const within = async (ms: number, done: () => Promise<boolean>): Promise<boolean> => {
    for (const from = Date.now(); Date.now() - from < ms; await sleep(250)) {
        if (await done()) {
            return true;
        }
    }
    return false;
};

const rowsOf = async (box: Box): Promise<readonly Row[]> =>
    (await box.hand.json<{ readonly messages: readonly Row[] }>({ path: `/agents/${CONVERSATION}/transcript` })).messages;

export const agentsAtWork = faultCase({
    name: "agents-at-work",
    breaks: "the daemon is killed while an agent's command runs",
    checks: {
        over: { expect: "the agent's turn comes to its end", today: "holds" },
        goesOn: {
            expect: "it goes on where it was, each step taken once",
            today: "fails",
            because: "the agent ends with the daemon, and its turn is run again",
            holdsWith: ["held-agents"],
        },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "agents-at-work", {
            env: { ANTHROPIC_BASE_URL: MODEL_URL, ANTHROPIC_API_KEY: "fake" },
            files: [
                { to: "/faults/model.mjs", content: bundledModel() },
                { to: "/faults/script.json", content: JSON.stringify({ work: SCRIPT }) },
            ],
        });
        const { hand } = box;
        await box.launch("exec node /faults/model.mjs");
        await hand.json({
            method: "POST",
            path: "/agent",
            body: { conversationId: CONVERSATION, prompt: "case:work please", permissionMode: "bypassPermissions" },
        });
        if (!(await within(REACHED_WITHIN_MS, async () => (await hand.read(RAN)) !== undefined))) {
            throw new Error("the agent's first command never ran, so none was at work to be cut");
        }
        await sleep(UNDER_WAY_MS);
        const killedAt = await hand.signal((await box.daemon()).pid, "SIGKILL");
        await box.untilReady({ after: killedAt });
        await hand.write(LET_GO, "");
        const from = Date.now();
        const over = await within(OVER_WITHIN_MS, async () => {
            const { run } = await hand.json<{ readonly run?: string }>({ path: `/agents/${CONVERSATION}` });
            return run === undefined && (await rowsOf(box)).at(-1)?.text === CLOSING;
        });
        const [rows, asked, ran] = await Promise.all([rowsOf(box), askedOf(box), hand.read(RAN)]);
        const lines = (ran ?? "").trim().split("\n").join(", ");
        // What the daemon says in a turn it runs again, where one that went on has only the agent's own rows.
        const notice = rows.find(({ role }) => role === "notice")?.text;
        const once = notice === undefined && lines === "began, ended" && asked.every((times) => times === 1);
        return {
            over: { held: over, saw: over ? `${seconds(Date.now() - from)} after the daemon was back` : "it never did" },
            goesOn: {
                held: once,
                saw: `its command ${lines}, its model asked ${asked.join(", ")} times for its three steps${notice === undefined ? "" : `, and told: ${notice}`}`,
            },
        };
    },
});
