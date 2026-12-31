import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SECOND_CONFIRMED_MS } from "@intentic/api-contract/ingress";
import { awaitWord, followSecond, readSecond, type SecondBoot, secondAfter, secondForBoot, writeSecond } from "./second.js";
import { holdStandby, readStandby, standbyAtBoot, standbyInfo, standbyRefusal, writeStandby } from "./standby.js";

const NOW = Date.UTC(2026, 11, 31, 12);
const MINUTE = 60_000;
const SPARE = { host: "spare", os: "linux", manager: "ic", since: "x" } as const;
const logger = { warn: jest.fn(), info: jest.fn() };

let historyRoot: string;
beforeEach(async () => {
    historyRoot = await mkdtemp(join(tmpdir(), "second-"));
});
afterEach(async () => {
    holdStandby(undefined);
    await rm(historyRoot, { recursive: true, force: true });
});

type Answer = Awaited<ReturnType<SecondBoot["ask"]>>;
const answers = (status: number, data?: Record<string, unknown>): Answer => ({ status, body: "", data }) as unknown as Answer;
const offline = async (): Promise<Answer> => {
    throw new Error("getaddrinfo ENOTFOUND");
};
const boot = (ask: SecondBoot["ask"]) => secondForBoot({ historyRoot, ask, logger, now: () => NOW });
const named = (confirmedAt?: number) => writeSecond(historyRoot, { v: 1, host: "spare", namedAt: NOW - 86_400_000, ...(confirmedAt === undefined ? {} : { confirmedAt }) });

describe("a boot with a second computer named", () => {
    it("asks nothing and starts when none is", async () => {
        const ask = jest.fn(offline);
        expect(await boot(ask)).toBeUndefined();
        expect(ask).not.toHaveBeenCalled();
    });

    it("goes on standby when the platform says the other one runs it, and is still there on the next boot without a network", async () => {
        await named();
        const standby = await boot(async () => answers(200, { ok: true, active: false, activeHost: SPARE, activeEpoch: 3 }));
        expect(standby).toEqual({ v: 1, since: NOW, activeHost: SPARE, activeEpoch: 3 });
        expect(await standbyAtBoot(historyRoot)).toEqual(standby);
        expect(standbyInfo()).toEqual({ host: "spare (linux)", since: new Date(NOW).toISOString() });
    });

    it("starts when the platform holds it for the one, or refuses it for something else", async () => {
        await named();
        expect(await boot(async () => answers(200, { ok: true, active: true }))).toBeUndefined();
        expect(await boot(async () => answers(200, { ok: true }))).toBeUndefined();
        expect(await boot(async () => answers(404))).toBeUndefined();
        expect(await readStandby(historyRoot)).toBeUndefined();
    });

    it("comes back without a network: waits, runs nothing, and says what would start it", async () => {
        await named(NOW - 3 * 60 * MINUTE);
        const waiting = await boot(offline);
        expect(waiting).toEqual({ v: 1, since: NOW, waitingFor: "spare" });
        // Nothing on disk: the next boot asks again.
        expect(await readStandby(historyRoot)).toBeUndefined();
        expect(standbyInfo()).toEqual({ host: "spare", since: new Date(NOW).toISOString(), waiting: true });
        expect(waiting === undefined ? "" : standbyRefusal(waiting)).toContain("ic sandbox claim");
        // A platform down behind its proxy has said nothing either.
        expect(await boot(async () => answers(502))).toEqual(waiting);
    });

    it("starts without the platform only while its last word is younger than the lease", async () => {
        await named(NOW - SECOND_CONFIRMED_MS + 1);
        expect(await boot(offline)).toBeUndefined();
        await named(NOW - SECOND_CONFIRMED_MS);
        expect(await boot(offline)).toMatchObject({ waitingFor: "spare" });
        // A clock that was set back proves nothing.
        await named(NOW + MINUTE);
        expect(await boot(offline)).toMatchObject({ waitingFor: "spare" });
    });
});

describe("a copy that waits", () => {
    const settle = async (ask: SecondBoot["ask"]): Promise<string[]> => {
        const said: string[] = [];
        jest.useFakeTimers();
        try {
            const done = awaitWord({ historyRoot, ask, logger, now: () => NOW }, (reason) => said.push(reason), new AbortController().signal);
            let over = false;
            void done.finally(() => (over = true));
            // Its reads are real file I/O, which no fake timer moves: as many turns as a busy machine needs.
            for (let step = 0; step < 20_000 && !over; step += 1) {
                jest.advanceTimersByTime(30_000);
                await new Promise((resolve) => setImmediate(resolve));
            }
            await done;
        } finally {
            jest.useRealTimers();
        }
        return said;
    };

    it("asks until it is told, and restarts into what it was told", async () => {
        await named();
        let left = 3;
        const run = await settle(async (signal) => (left-- > 0 ? await offline() : (signal.throwIfAborted(), answers(200, { ok: true, active: true }))));
        expect(run).toEqual([expect.stringContaining("the one that runs the sandbox")]);
        // The word lasts over the restart that follows it.
        expect((await readSecond(historyRoot))?.confirmedAt).toBe(NOW);
        expect(await settle(async () => answers(200, { ok: true, active: false, activeHost: SPARE }))).toEqual([expect.stringContaining("spare (linux) runs this sandbox")]);
        expect(await readStandby(historyRoot)).toMatchObject({ activeHost: SPARE });
    });

    it("ends with the daemon that waits", async () => {
        await named();
        const run = new AbortController();
        const done = awaitWord({ historyRoot, ask: offline, logger }, () => expect.unreachable("settled"), run.signal);
        run.abort();
        await done;
    });
});

describe("who is named, as each accepted announce says it", () => {
    const held = { v: 1 as const, host: "spare", namedAt: NOW - 10 * MINUTE };

    it("keeps the platform's word and its moment, and nothing for a sandbox nobody was named for", () => {
        expect(secondAfter(undefined, { active: true, second: {} }, NOW)).toBeUndefined();
        expect(secondAfter(undefined, { active: true, second: { host: "spare" } }, NOW)).toEqual({ v: 1, host: "spare", namedAt: NOW, confirmedAt: NOW });
        expect(secondAfter(held, { active: true, second: { host: "third" } }, NOW)).toEqual({ ...held, host: "third", confirmedAt: NOW });
        // A copy that is not the one gets no word to start on.
        expect(secondAfter(held, { active: false, second: { host: "spare" } }, NOW)).toEqual(held);
        // A platform from before all this.
        expect(secondAfter(held, { active: true }, NOW)).toEqual({ ...held, confirmedAt: NOW });
    });

    it("drops one its owner took back, and one the platform never came to know", () => {
        expect(secondAfter(held, { active: true, second: { droppedAt: NOW - MINUTE } }, NOW)).toBeUndefined();
        // Taken back before this naming, which the second computer has yet to say.
        expect(secondAfter(held, { active: true, second: { droppedAt: NOW - 60 * MINUTE } }, NOW)).toEqual({ ...held, confirmedAt: NOW });
        expect(secondAfter(held, { active: true, second: {} }, NOW + 60 * MINUTE)).toBeUndefined();
    });

    it("is kept on the volume in step", async () => {
        await followSecond(historyRoot, { active: true, second: { host: "spare" } }, NOW);
        expect(JSON.parse(await readFile(join(historyRoot, ".ic/second.json"), "utf8"))).toEqual({ v: 1, host: "spare", namedAt: NOW, confirmedAt: NOW });
        await followSecond(historyRoot, { active: true, second: { droppedAt: NOW + 1 } }, NOW + 2);
        expect(await readSecond(historyRoot)).toBeUndefined();
    });
});

it("a copy already on standby is no copy that asks: its record stands until it is claimed", async () => {
    await writeStandby(historyRoot, { v: 1, since: NOW, activeHost: SPARE });
    expect(await standbyAtBoot(historyRoot)).toMatchObject({ activeHost: SPARE });
});
