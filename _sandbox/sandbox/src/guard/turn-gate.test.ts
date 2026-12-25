import { WORKSPACE_ROOT } from "@intentic/constants";
import { consultWith, vendorSubject } from "./command-guard.js";
import { createTurnGate, type TurnGateInput } from "./turn-gate.js";
import { conversationTainted } from "./turn-taint.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

// Built by the production helper rather than spelled out, so this file isn't a second opinion on its shape.
const SUBJECT = vendorSubject("bash");

const turn = (overrides: Partial<Parameters<typeof createTurnGate>[0]> = {}): Parameters<typeof createTurnGate>[0] => ({
    cards,
    signal: new AbortController().signal,
    ...overrides,
});

test("a turn's taint is published for its conversation, named by who woke it, and gone once it is released", () => {
    const { taint, release } = createTurnGate(turn({ conversationId: "c1", outsideWake: "discord", rulebook: "none" }));
    expect(conversationTainted("c1")).toBe(true);
    // A stranger's wake outranks the missing gate as the reason.
    expect(taint.source()).toBe("discord");
    release();
    expect(conversationTainted("c1")).toBe(false);
});

// `parks`: an ask is a card; otherwise it is refused. A runtime with no command gate at all is tainted from birth.
test.each<[TurnGateInput["rulebook"], { readonly parks: boolean; readonly source: string | undefined }]>([
    ["hooks", { parks: true, source: undefined }],
    ["approval", { parks: true, source: undefined }],
    [undefined, { parks: true, source: undefined }],
    ["refuse-only", { parks: false, source: undefined }],
    ["none", { parks: false, source: "a runtime with no command gate" }],
])("a runtime declaring rulebook %p", async (rulebook, expected) => {
    const { gate, taint, release } = createTurnGate(turn({ judge: async () => ({ decision: "ask", sentence: "Discards commits." }), ...(rulebook === undefined ? {} : { rulebook }) }));
    const step = await gate.consult("git push --force origin main", SUBJECT).next();
    release();
    expect({ parks: step.done !== true, source: taint.source() }).toEqual(expected);
    if (step.done === true) {
        expect(step.value).toMatchObject({ allow: false, reason: expect.stringContaining("cannot pause to ask") });
    }
});

test("every vendor runtime's gate refuses a walk of a shared root or a stash pop, whatever its rulebook", async () => {
    for (const rulebook of ["hooks", "approval", "refuse-only"] as const) {
        const { gate, release } = createTurnGate(turn({ rulebook, judging: "off" }));
        for (const [command, said] of [
            ["find / -maxdepth 6 -name SKILL.md", "walks the whole filesystem"],
            ["git stash pop", "git diff HEAD > /tmp/<name>.patch"],
        ] as const) {
            const outcome = await consultWith(gate, command, SUBJECT, () => undefined, { cwd: WORKSPACE_ROOT });
            expect(outcome.allow, `${rulebook}: ${command}`).toBe(false);
            expect(outcome.allow === false ? outcome.reason : "").toContain(said);
        }
        release();
    }
});
