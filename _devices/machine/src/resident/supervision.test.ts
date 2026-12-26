import { type BeforeSignInStart, startBeforeSignInAgent, startDirectly } from "./supervision.js";

/* An update restarts the agent it replaced. With nobody signed in that agent is the boot task's, and the login entry
   cannot start one: omen's agent stayed on 1.444.0 from 2026-12-09 on, so nothing released after it ever ran there. */

const starting = (over: Partial<BeforeSignInStart>) => {
    const calls: string[] = [];
    const start: BeforeSignInStart = {
        task: () => {
            calls.push("task");
            return true;
        },
        came: async () => ({ pid: 7 }),
        spawn: async (args) => {
            calls.push(`spawn ${args.join(" ")}`);
            return 8;
        },
        ...over,
    };
    return { calls, start };
};

describe("startBeforeSignInAgent", () => {
    it("starts the agent through the task that started it", async () => {
        const { calls, start } = starting({});
        const said: string[] = [];
        await startBeforeSignInAgent((line) => void said.push(line), start);
        expect(calls).toEqual(["task"]);
        expect(said.join("\n")).toContain("pid 7");
    });

    it("asks the task again while its last run winds down", async () => {
        const { calls, start } = starting({
            came: async (reask) => {
                await reask();
                return { pid: 7 };
            },
        });
        await startBeforeSignInAgent(() => undefined, start);
        expect(calls).toEqual(["task", "task"]);
    });

    it("starts it directly, still as the agent of nobody's session, where the task is gone or brings nothing up", async () => {
        const gone = starting({ task: () => false });
        await startBeforeSignInAgent(() => undefined, gone.start);
        expect(gone.calls).toEqual(["spawn run --foreground --before-sign-in"]);
        const silent = starting({ came: async () => undefined });
        await startBeforeSignInAgent(() => undefined, silent.start);
        expect(silent.calls).toEqual(["task", "spawn run --foreground --before-sign-in"]);
    });
});

describe("startDirectly", () => {
    const leaves = async (): Promise<number> => await Promise.reject(new Error("started and stopped immediately"));

    it("takes the agent that got there first for the one it wanted", async () => {
        const said: string[] = [];
        await startDirectly((line) => void said.push(line), { spawn: leaves, running: async () => ({ pid: 6766 }) });
        expect(said.join("\n")).toContain("pid 6766");
    });

    it("says what went wrong where none runs", async () => {
        await expect(startDirectly(() => undefined, { spawn: leaves, running: async () => undefined })).rejects.toThrow("stopped immediately");
    });
});
