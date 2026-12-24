import type { IcRun } from "./ic-rounds.js";
import { newWatchState, runWatchRound, watchNews, watchTargets } from "./probation-watch.js";

/* The watch's DECISIONS, without timers or an ic: which sandboxes each minute asks about, when the sweep runs, and
   which of ic's answers are worth a line. */

const NOW = 1_800_000_000_000;
const MIN = 60_000;

test("a minute's watch covers every record naming a phase, except a sandbox this process's own flow is touching", () => {
    const records = [
        { slug: "cut", phase: "cutover", at: NOW },
        { slug: "proving", phase: "probation", at: NOW },
        { slug: "mine", phase: "cutover", at: NOW },
        { slug: "idle" },
    ];
    expect(watchTargets(records, new Set(["mine"]))).toEqual(["cut", "proving"]);
});

// Something the watch DID is always said; a state it is IN (watching, busy) is said when it begins, not every minute.
test("only news is logged: never 'none', and a standing answer once per stretch", () => {
    const last = new Map<string, string>();
    expect(watchNews([{ slug: "work", action: "watching" }], last)).toEqual(["probation watch work: watching"]);
    expect(watchNews([{ slug: "work", action: "watching" }], last)).toEqual([]);
    expect(watchNews([{ slug: "work", action: "busy" }], last)).toEqual(["probation watch work: busy"]);
    expect(watchNews([{ slug: "work", action: "restored", reason: "the new version never came up" }, { slug: "other", action: "none" }], last)).toEqual([
        "probation watch work: restored — the new version never came up",
    ]);
});

// A watch whose sweep is due half a minute after start, over one sandbox on probation, and what it asked of ic.
const setup = () => {
    const state = newWatchState(NOW - MIN / 2);
    const asked: (string | undefined)[] = [];
    const lines: string[] = [];
    const fake: { answer: IcRun | undefined; busy: Set<string> } = { answer: undefined, busy: new Set() };
    const round = async (now: number): Promise<void> =>
        await runWatchRound(
            state,
            [{ slug: "work", phase: "probation", at: NOW }],
            async (slug) => {
                asked.push(slug);
                return await Promise.resolve(fake.answer ?? { code: 0, output: `checking…\n${JSON.stringify({ slug: "work", action: "restored" })}\nnot json {\n` });
            },
            (line) => lines.push(line),
            { now, busy: fake.busy },
        );
    return { fake, asked, lines, round };
};

test("the first round after start is the sweep, the rounds after it ask only about the records, and the sweep is due again in ten minutes", async () => {
    const { fake, asked, lines, round } = setup();
    // Not while a flow of this process holds a sandbox: ic would wait for that flow's lock, and the minute's watch with it.
    fake.busy.add("other");
    await round(NOW);
    expect(asked).toEqual(["work"]);
    fake.busy.clear();
    await round(NOW + MIN);
    await round(NOW + 2 * MIN);
    await round(NOW + 11 * MIN);
    expect(asked).toEqual(["work", undefined, "work", undefined]);
    expect(lines).toEqual(Array.from({ length: 4 }, () => "probation watch work: restored"));
});

// An ic that cannot sweep (one from before `watch`, a docker that is down) is asked again less and less often.
test("a failing sweep says why and waits longer each time, and one that answers resets the wait", async () => {
    const { fake, asked, lines, round } = setup();
    const sweeps = (): number => asked.filter((slug) => slug === undefined).length;
    fake.answer = { code: 2, output: "error: unrecognized subcommand 'watch'" };
    await round(NOW);
    expect(lines).toEqual(["probation watch: the sweep over every sandbox failed (attempt 1, next in 20 minutes) — error: unrecognized subcommand 'watch'"]);
    await round(NOW + 19 * MIN);
    expect(sweeps()).toBe(1);
    await round(NOW + 20 * MIN);
    await round(NOW + 49 * MIN);
    expect(sweeps()).toBe(2);
    fake.answer = undefined;
    await round(NOW + 50 * MIN);
    await round(NOW + 60 * MIN);
    expect(sweeps()).toBe(4);
});
