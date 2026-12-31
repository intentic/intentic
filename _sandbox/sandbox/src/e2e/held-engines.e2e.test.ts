import type { ScriptedStep } from "@intentic/fake-model";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { e2eTier } from "@intentic/testing/e2e";
import { until } from "../harness/e2e-harness.js";
import { FAULTS_DIR, MODEL_PORT } from "./held-agents-model.testing.js";
import { HELD_UP, type HeldBox, nothingHeld, startHeldBox } from "./held-box.testing.js";

// What held-agents.e2e.test.ts proves of Claude Code, of every other engine whose agents outlive the daemon
// (agent/run/held/held-engine.ts): its real CLI on a scripted model, the daemon of a real sandbox killed with -9 under it.
// Some turns finish a command while no daemon is there, and go no further: what a command prints is the daemon's to mask, and
// most models are reached through it. One of them then ends, one goes into a call the owner's rules hold, which may not run
// before a person was asked. Each case is run a second time with nothing in its way, and the rows have to be the same.
const tier = e2eTier("engines over a daemon that is killed (real container, real CLIs, fake model)", { enabledBy: "INTENTIC_E2E" });

const WORDS = Array.from({ length: 60 }, (_word, n) => `word${String(n)}`).join(" ");
const PICK = { kind: "question", answers: { "Which one?": ["Blue"] } };
const ONCE = { kind: "permission", decision: "once" };
const OPTIONS = [{ label: "Red", description: "r" }, { label: "Blue", description: "b" }];

// Held for a person at every setting (sandbox-contract policy/safety-policy.ts), and it says that it ran.
const ran = (name: string): string => `${FAULTS_DIR}/ran-${name}`;
const gated = (name: string): string => `rm -rf /history/nothing-here; echo ran >> ${ran(name)}; echo allowed`;

interface Case {
    readonly script: readonly ScriptedStep[];
    // The step the turn has to be at when the daemon dies.
    readonly at: number;
    // Its command is let go while no daemon is there.
    readonly alone?: true;
    readonly turn?: Record<string, unknown>;
    readonly answer?: Record<string, unknown>;
    // Said into the turn with the daemon that dies, and with the one after it.
    readonly before?: string;
    readonly after?: string;
}

const CASES: Record<string, Case> = {
    streaming: { script: [{ shell: "echo first" }, { text: `Starting. ${WORDS} END`, overMs: 4_000 }], at: 1 },
    command: { script: [{ shell: `echo begin; ${HELD_UP}; echo end` }, { shell: "echo next" }, { text: "Both ran." }], at: 0, turn: { isolated: true } },
    // A tool of the daemon's own, which waits for a person.
    question: { script: [{ call: { name: "mcp__ui__ask", args: { questions: [{ question: "Which one?", header: "Pick", options: OPTIONS }] } } }, { text: "Thanks." }], at: 0, answer: PICK },
    permission: { script: [{ shell: gated("permission") }, { text: "Ran it." }], at: 0, answer: ONCE },
    steered: { script: [{ shell: `${HELD_UP}; echo heard` }, { text: "Heard both." }], at: 0, before: "steer:before please", after: "steer:after please" },
    ended: { script: [{ shell: `${HELD_UP}; echo alone` }, { text: "Finished by itself." }], at: 0, alone: true },
    gated: { script: [{ shell: `${HELD_UP}; echo alone` }, { shell: gated("gated") }, { text: "Ran it once allowed." }], at: 0, alone: true, answer: ONCE },
};

interface Engine {
    readonly harness: string;
    // Its own way to ask a person, over the stream it is run by.
    readonly cases: Readonly<Record<string, Case>>;
    // An answer that was under way broke off with the daemon, which its model is reached through, and is asked for again.
    readonly streamsThrough: boolean;
    // It says that it makes a call over one way and asks about it over another, so whether the card or the call is drawn first is
    // chance in any turn of its: what its rows hold is compared, not which of two neighbours holds it.
    readonly asksBeside?: true;
    // No image may carry its program: some 290 MB come down with the first turn that needs it (runtimes/muse/muse-cli.ts).
    readonly fetched?: true;
}

// Neighbours of the agent's as one row: nothing said, called or asked is left out, and nothing twice becomes once.
const together = (rows: readonly TranscriptRow[]): TranscriptRow[] =>
    rows.reduce<TranscriptRow[]>((all, row) => {
        const last = all.at(-1);
        if (last?.role !== "assistant" || row.role !== "assistant") {
            return [...all, row];
        }
        return [...all.slice(0, -1), { ...last, ...row, text: `${last.text}${row.text}`, tools: [...(last.tools ?? []), ...(row.tools ?? [])] }];
    }, []);

const ENGINES: readonly Engine[] = [
    {
        harness: "codex",
        cases: {
            approval: { script: [{ shell: "echo allowed" }, { text: "Ran it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
        },
        streamsThrough: true,
    },
    {
        harness: "pi",
        cases: { dialog: { script: [{ call: { name: "ask_user", args: { question: "Which one?", options: ["Red", "Blue"] } } }, { text: "Thanks." }], at: 0, answer: PICK } },
        streamsThrough: false,
        asksBeside: true,
    },
    {
        harness: "opencode",
        cases: {
            dialog: { script: [{ call: { name: "question", args: { questions: [{ question: "Which one?", header: "Pick", options: OPTIONS }] } } }, { text: "Thanks." }], at: 0, answer: PICK },
            approval: { script: [{ shell: "echo allowed" }, { text: "Ran it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
        },
        streamsThrough: true,
    },
    {
        harness: "muse",
        cases: {
            // Its shell stops waiting for a command, ten seconds in, once something was said: a card holds the turn up instead.
            steered: { script: [{ shell: "echo heard" }, { text: "Heard both." }], at: 0, turn: { permissionMode: "default" }, before: "steer:before please", after: "steer:after please", answer: ONCE },
            dialog: { script: [{ call: { name: "request_user_input", args: { questions: [{ id: "which", question: "Which one?", header: "Pick", options: OPTIONS }] } } }, { text: "Thanks." }], at: 0, answer: PICK },
            approval: { script: [{ shell: "echo allowed" }, { text: "Ran it." }], at: 0, turn: { permissionMode: "default" }, answer: ONCE },
        },
        streamsThrough: true,
        asksBeside: true,
        fetched: true,
    },
];

const LATE = ["command", "ended", "gated", "steered", "streaming"];

// The turn of a case that nothing disturbs.
const calm = (name: string): string => `calm${name}`;

// What the rows say, without what differs from one run to the next: ids and times, a hook's own folder, how long a turn of over
// a minute took, and the point a message can be gone back to, which one said before the daemon went has lost.
const said = (rows: readonly TranscriptRow[]): unknown =>
    JSON.parse(
        JSON.stringify(
            rows.filter(({ noticeCode }) => noticeCode?.code !== "timeSpent"),
            (key, value: unknown) => (/^(id|run|rewindIndex|.*At|.*Id|.*Ms)$/u.test(key) ? undefined : value),
        )
            .replaceAll("calm", "")
            .replaceAll(/intentic-mask-\w+\/[\w-]+\.json|intentic-mask-\w+/gu, "mask"),
    );

describe.skipIf(!tier.runs).each(ENGINES)(`${tier.title}: $harness`, ({ harness, cases: own, streamsThrough, asksBeside, fetched }) => {
    const cases: Readonly<Record<string, Case>> = { ...CASES, ...own };
    const names = Object.keys(cases);
    let box: HeldBox;

    beforeAll(async () => {
        const scripts = Object.entries(cases).flatMap(([name, { script }]) => [
            [name, script],
            [calm(name), script],
        ]);
        box = await startHeldBox("held-agents,held-engines", Object.fromEntries([...scripts, ["fetch", [{ text: "Here." }]]]));
        await box.call("POST", "/capabilities", { id: "fake", kind: "endpoint", config: { baseUrl: `http://127.0.0.1:${String(MODEL_PORT)}/v1`, protocol: "openai", apiKey: "fake" } });
        if (fetched === true) {
            await box.start("fetch", { agent: "endpoint/fake", harness, model: "fake-model" });
            await box.reached({ fetch: 0 }, 600_000);
            await box.over(["fetch"]);
            await nothingHeld(box);
        }
    }, 1_200_000);

    afterAll(async () => {
        await box?.stop();
    }, 120_000);

    // Each case under the name `as` gives it, at its step. A few at a time, since a CLI that starts among many others misses
    // its deadlines; those that go on by themselves meanwhile go last.
    const atStep = async (as: (name: string) => string): Promise<void> => {
        const waiting = names.toSorted((one, other) => LATE.indexOf(one) - LATE.indexOf(other));
        while (waiting.length > 0) {
            const some = waiting.splice(0, 3);
            await Promise.all(some.map((name) => box.start(as(name), { agent: "endpoint/fake", harness, model: "fake-model", ...cases[name]!.turn })));
            await box.reached(Object.fromEntries(some.map((name) => [as(name), cases[name]!.at])));
        }
        // Into the answer, the command or the card the step above opened.
        await new Promise((resolve) => setTimeout(resolve, 2_500));
    };

    // Every case of `chosen` under the name `as` gives it, answered and steered to its end.
    const finished = async (chosen: readonly string[], as: (name: string) => string, when: readonly ("before" | "after")[]): Promise<void> => {
        for (const say of when) {
            await Promise.all(chosen.map(async (name) => (cases[name]![say] === undefined ? undefined : box.steer(as(name), cases[name]![say]!))));
        }
        await box.letGo(chosen.map(as));
        for (const name of chosen) {
            const { answer } = cases[name]!;
            if (answer !== undefined) {
                await box.answer(as(name), answer);
            }
        }
        await box.over(chosen.map(as));
    };

    it("each goes on with the next daemon, and nothing is done, drawn or asked for twice, or let through", async () => {
        await atStep((name) => name);
        await box.steer("steered", cases["steered"]!.before!);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const held = await box.agents();
        expect(Object.keys(held).toSorted()).toEqual(names.toSorted());

        // The next daemon is stopped as it starts, so the turns are alone for as long as they need.
        const dying = await box.daemon();
        await box.inside(`kill -9 ${dying}`);
        const next = await until(async () => {
            const pid = await box.daemon();
            return pid === "" || pid === dying ? undefined : pid;
        }, "the next daemon's process");
        await box.inside(`kill -STOP ${next}`);
        const alone = names.filter((name) => cases[name]!.alone === true);
        await box.letGo(alone);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        // Really alone: a pid read wrong stops nothing, and the turns then went on with a daemon that ran.
        expect(await box.inside(`ps -o pid=,stat= -p ${next} | tr -s ' ' | cut -c1-20`)).toMatch(new RegExp(`^ ?${next} T`, "u"));
        const unasked = await box.inside(`cat ${ran("gated")} ${ran("permission")} 2>/dev/null || true`);
        await box.inside(`kill -CONT ${next}`);
        await box.nextDaemon(dying);
        expect(unasked).toBe("");

        // By the very agents that were at work; the turn of the one nobody holds up may be over already.
        const others = names.filter((name) => name !== "ended");
        await until(async () => (await Promise.all(others.map(box.summary))).every(({ run }) => run !== undefined) || undefined, "every turn gone on with");
        const now = await box.agents();
        expect(others.filter((name) => now[name] !== held[name])).toEqual([]);
        await until(async () => (await box.summary("gated")).chat?.offers?.some(({ kind }) => kind === "answer") === true || undefined, "the card of the call nobody was there for");
        expect(await box.inside(`cat ${ran("gated")} ${ran("permission")} 2>/dev/null || true`)).toBe("");
        await finished(names, (name) => name, ["after"]);
        expect(await box.inside(`cat ${ran("gated")} ${ran("permission")}`)).toBe("ran\nran");

        await nothingHeld(box);

        await atStep(calm);
        await finished(names, calm, ["before", "after"]);
        const steps = await box.asked();
        const askedOf = (name: string): readonly number[] => steps.filter((step) => step.case === name).map(({ step }) => step);
        const each = async <T,>(of: (name: string) => T | Promise<T>): Promise<Record<string, T>> => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await of(name)] as const)));
        const drawn = async (name: string): Promise<unknown> => {
            const rows = await box.rows(name);
            return said(asksBeside === true ? together(rows) : rows);
        };
        expect(await each(drawn)).toEqual(await each((name) => drawn(calm(name))));
        expect(await each(askedOf)).toEqual(await each((name) => [...askedOf(calm(name)), ...(name === "streaming" && streamsThrough ? [1] : [])]));
        expect(await each(async (name) => (await box.summary(name)).status)).toEqual(await each(() => "idle"));
        expect(steps.findLast((step) => step.case === "steered")?.steers).toEqual(["steer:before", "steer:after"]);
        // Two rounds of real turns over a daemon that takes seconds to come back, on a machine that may be building beside it.
    }, 420_000);
});
