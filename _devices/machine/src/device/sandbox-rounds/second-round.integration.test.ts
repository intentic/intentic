import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IcRun } from "../tools/ic-run.js";
import { namedForAny, secondRound } from "./second-round.js";

const SLUG = "sandbox-850b3ad46a90";
const TAKE = ["sandbox", "take-over", SLUG, "--yes", "--json"];

const world = (answers: (args: readonly string[]) => IcRun | Promise<IcRun>, named = true) => {
    const ran: (readonly string[])[] = [];
    const said: string[] = [];
    const { round, taking } = secondRound((line) => void said.push(line), {
        named: async () => named,
        run: async (args) => {
            ran.push(args);
            return await answers(args);
        },
    });
    return { round, taking, ran, said };
};

const heard = (...lines: object[]): IcRun => ({ code: 0, output: lines.map((line) => JSON.stringify(line)).join("\n") });

test("a computer named for nothing starts no ic", async () => {
    const { round, ran } = world(() => heard({ named: 0 }), false);
    await round();
    expect(ran).toEqual([]);
});

test("nothing is taken over without the owner's press", async () => {
    const { round, ran } = world(() => heard({ named: 1 }));
    await round();
    await round();
    expect(ran.map((args) => args[2])).toEqual(["ask", "ask"]);
});

test("a press runs one takeover, and the asking goes on beside it", async () => {
    const over = Promise.withResolvers<IcRun>();
    const { round, taking, ran, said } = world((args) => (args[1] === "take-over" ? over.promise : heard({ slug: SLUG, take: true }, { named: 1 })));
    await round();
    await round();
    expect(ran.filter((args) => args[1] === "take-over")).toEqual([TAKE]);
    expect(ran.filter((args) => args[2] === "ask")).toHaveLength(2);
    over.resolve({ code: 0, output: "" });
    await taking.get(SLUG);
    expect(said.at(-1)).toContain("runs on this computer now");
    expect(taking.size).toBe(0);
});

test("a takeover that fails says why, and an ask that fails is said once", async () => {
    const failing = world((args) => (args[1] === "take-over" ? { code: 1, output: "Error: the drive is gone" } : heard({ slug: SLUG, take: true })));
    await failing.round();
    await failing.taking.get(SLUG);
    expect(failing.said.at(-1)).toContain("the drive is gone");

    const old = world(() => ({ code: 2, output: "unrecognized subcommand 'second'" }));
    await old.round();
    await old.round();
    expect(old.said).toHaveLength(1);
});

test("being named is a record in ic's home", async () => {
    const home = mkdtempSync(join(tmpdir(), "ic-second-"));
    expect(await namedForAny(home)).toBe(false);
    mkdirSync(join(home, "second"));
    writeFileSync(join(home, "second", `${SLUG}.pair`), "");
    expect(await namedForAny(home)).toBe(false);
    writeFileSync(join(home, "second", `${SLUG}.json`), "{}");
    expect(await namedForAny(home)).toBe(true);
});
