import type { CommandRun } from "../../schemas/ci.js";
import { followCommandRun } from "../command-run.js";

const RUNNING: CommandRun = { status: "running", command: "pnpm test", output: "" };
const PASSED: CommandRun = { status: "passed", command: "pnpm test", output: "ok" };

test("a poll that fails is reported and retried, and the run is still followed to its verdict", async () => {
    const answers: Array<CommandRun | Error> = [new Error("daemon restarting"), RUNNING, PASSED];
    const errors: unknown[] = [];
    const settled = await followCommandRun(
        async () => {
            const next = answers.shift();
            if (next instanceof Error) {
                throw next;
            }
            return next as CommandRun;
        },
        { intervalMs: 1, onError: (cause) => errors.push(cause) },
    );
    expect(settled).toEqual(PASSED);
    expect(errors).toEqual([new Error("daemon restarting")]);
});

test("a throw from onState is the caller's bug and reaches the caller, not a poll failure retried forever", async () => {
    const errors: unknown[] = [];
    const following = followCommandRun(async () => RUNNING, {
        intervalMs: 1,
        onState: () => {
            throw new TypeError("state.session is undefined");
        },
        onError: (cause) => errors.push(cause),
    });
    await expect(following).rejects.toThrow("state.session is undefined");
    expect(errors).toEqual([]);
});

// A run followed on the daemon's word: read once at the start, again each time it says the run moved, never on a timer;
// a failed read is retried after the interval, since no word is coming for a read that never landed.

const run = (status: CommandRun["status"]): CommandRun => ({ status, command: "git push", output: "" });

// A hand-driven `changed`: each wait it is asked for resolves when the test says the run moved.
const announcer = () => {
    const waits: { readonly signal: AbortSignal; readonly resolve: () => void }[] = [];
    return {
        changed: (signal: AbortSignal): Promise<void> =>
            new Promise((resolve) => {
                waits.push({ signal, resolve });
                signal.addEventListener("abort", () => resolve(), { once: true });
            }),
        moved: (): void => {
            for (const wait of waits.splice(0)) {
                wait.resolve();
            }
        },
        live: (): number => waits.filter((wait) => !wait.signal.aborted).length,
    };
};

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe(`followCommandRun with a push to wait on`, () => {
    it(`reads again only when the run is said to have moved`, async () => {
        const said = announcer();
        const answers = [run("running"), run("running"), run("passed")];
        const read = jest.fn(async () => answers.shift() ?? run("passed"));
        const followed = followCommandRun(read, { intervalMs: 60_000, changed: said.changed, onError: () => undefined });

        await settle();
        expect(read).toHaveBeenCalledTimes(1);
        await settle();
        expect(read).toHaveBeenCalledTimes(1);

        said.moved();
        await settle();
        expect(read).toHaveBeenCalledTimes(2);

        said.moved();
        expect((await followed)?.status).toBe("passed");
        expect(read).toHaveBeenCalledTimes(3);
        // Nothing is left listening once the run settled.
        expect(said.live()).toBe(0);
    });

    it(`does not miss a move that lands while the read is still out`, async () => {
        const said = announcer();
        let answer: (value: CommandRun) => void = () => undefined;
        const read = jest
            .fn<() => Promise<CommandRun>>()
            .mockImplementationOnce(() => new Promise<CommandRun>((resolve) => (answer = resolve)))
            .mockResolvedValue(run("passed"));
        const followed = followCommandRun(read, { intervalMs: 60_000, changed: said.changed, onError: () => undefined });
        await settle();

        said.moved();
        answer(run("running"));

        expect((await followed)?.status).toBe("passed");
        expect(read).toHaveBeenCalledTimes(2);
    });

    it(`stops following when its signal aborts, leaving nothing listening`, async () => {
        const said = announcer();
        const abort = new AbortController();
        const followed = followCommandRun(async () => run("running"), { intervalMs: 60_000, changed: said.changed, signal: abort.signal, onError: () => undefined });
        await settle();

        abort.abort();

        expect(await followed).toBeUndefined();
        expect(said.live()).toBe(0);
    });
});
