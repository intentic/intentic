import type { IcRun } from "./ic-rounds.js";
import { linkOpenSince, newWatchState, runWatchRound, watchNews, watchTargets } from "./probation-watch.js";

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

/* One look is a dozen `docker` programs and a probation lasts a day, so a new version nothing is wrong with rests until the
   ten-minute sweep. What may still fail is looked at every minute. */
test("a sandbox on probation rests while it is stopped, or settled with nothing held against it and its link open since", () => {
    const looks = (at: number, clean: boolean) => new Map([["work", { at, clean }]]);
    const isAsked = (record: object, last: ReturnType<typeof looks> = looks(NOW, true), openSince: number | undefined = NOW - 1): boolean =>
        watchTargets([{ slug: "work", phase: "probation", at: NOW, ...record }], new Set(), last, () => openSince).length === 1;
    expect(isAsked({ settled: true })).toBe(false);
    expect(isAsked({ stopped: true }, new Map(), undefined)).toBe(false);

    // Not settled yet, or an ic that does not say it.
    expect(isAsked({})).toBe(true);
    // Not looked at yet, or something was held against it then.
    expect(isAsked({ settled: true }, new Map())).toBe(true);
    expect(isAsked({ settled: true }, looks(NOW, false))).toBe(true);
    // A link that opened after the look: whatever broke the one before it, nobody has looked since.
    expect(isAsked({ settled: true }, looks(NOW, true), NOW + 1)).toBe(true);
    expect(watchTargets([{ slug: "work", phase: "probation", settled: true }], new Set(), looks(NOW, true))).toEqual(["work"]);
    // The sandbox is down until a cutover is finished or undone.
    expect(isAsked({ phase: "cutover", settled: true, stopped: true })).toBe(true);
});

test("a link's opening is found by the slug its sandbox is known under, and an unopened one's is not", () => {
    const at = (url: string, state: "open" | "connecting") => ({ url, reading: { state, openSince: 7 } });
    const links = [at("https://sandbox-0123456789ab.sbx.intentic.dev", "open"), at("https://sandbox-ba9876543210.sbx.intentic.dev", "connecting")];
    expect(["sandbox-0123456789ab", "sandbox-ba9876543210", "other"].map((slug) => linkOpenSince(links, slug))).toEqual([7, undefined, undefined]);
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

test("a settled sandbox is looked at by the sweep alone until its link breaks, and then until a look finds nothing", async () => {
    const state = newWatchState(NOW - MIN / 2);
    const asked: (string | undefined)[] = [];
    let openSince: number | undefined = NOW - 5 * MIN;
    let answer: object = { slug: "work", action: "watching" };
    const round = async (minute: number): Promise<number> => {
        const before = asked.length;
        await runWatchRound(
            state,
            [{ slug: "work", phase: "probation", at: NOW, settled: true }],
            async (slug) => {
                asked.push(slug);
                return await Promise.resolve({ code: 0, output: JSON.stringify(answer) });
            },
            () => undefined,
            { now: NOW + minute * MIN, busy: new Set(), openSince: () => openSince },
        );
        return asked.length - before;
    };
    // The first sweep is its first look.
    expect([await round(0), await round(1), await round(2)]).toEqual([1, 0, 0]);
    openSince = undefined;
    answer = { slug: "work", action: "watching", reason: "it does not answer" };
    expect([await round(3), await round(4)]).toEqual([1, 1]);
    openSince = NOW + 4.5 * MIN;
    expect(await round(5)).toBe(1);
    answer = { slug: "work", action: "watching" };
    expect([await round(6), await round(7), await round(8)]).toEqual([1, 0, 0]);
    expect(await round(10)).toBe(1);
    expect(asked.map((slug) => slug ?? "all")).toEqual(["all", "work", "work", "work", "work", "all"]);
});
