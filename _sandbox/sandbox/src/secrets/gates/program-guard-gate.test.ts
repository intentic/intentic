import { ASKED_IN, askHarness, noTo, OWNER, personGateCases, raisedCard, yesTo } from "../../guard/person-gate.testing.js";
import { opt } from "../../opt.js";
import { createProgramGuardGate, type ProgramWidenRequest } from "./program-guard-gate.js";

// Widening a secret's program guard: a card in the live conversation that only the owner's click answers, worded by what
// the change adds, and refused outright with nobody to ask.

const h = askHarness();
beforeEach(() => h.reset());
const gate = createProgramGuardGate(h.deps);

const request = (over: Partial<ProgramWidenRequest> = {}): ProgramWidenRequest => ({
    subject: "RDP_PASSWORD",
    from: { programs: ["mstsc.exe"], packages: [], anyField: false },
    to: { programs: ["mstsc.exe", "putty.exe"], packages: ["com.microsoft.rdc.androidx"], anyField: false },
    conversationId: ASKED_IN,
    signal: new AbortController().signal,
    ...over,
});

test("asks the owner on a card naming what the change adds", async () => {
    const pending = gate.widen(request());
    await h.reply(yesTo(await raisedCard(h)));
    expect(await pending).toEqual({ approvedBy: OWNER });
    expect(h.frames[0]).toEqual({
        kind: "permission",
        requestId: expect.any(String),
        toolName: "secrets.programs",
        title: "Let the agent type RDP_PASSWORD into putty.exe and the com.microsoft.rdc.androidx app without asking?",
        displayName: "Loosen program guard",
        explain: "RDP_PASSWORD is typed unasked only into mstsc.exe now. Typing it anywhere else asks the person at that computer first, every time.",
        reason: "only the owner can loosen a secret's program guard",
        alwaysAsks: true,
    });
});

test("words letting it into any field, and reports a decline", async () => {
    const pending = gate.widen(request({ to: { programs: ["mstsc.exe"], packages: [], anyField: true } }));
    await h.reply(noTo(await raisedCard(h)));
    expect(await pending).toEqual({ refusal: "The owner declined loosening RDP_PASSWORD's program guard, so the guard is unchanged." });
    expect(h.frames[0]).toMatchObject({ title: "Let the agent type RDP_PASSWORD into fields not marked as password fields without asking?" });
});

test("refuses a widening without a card when there is no live conversation to ask in", async () => {
    h.turnEnds();
    expect(await gate.widen(request())).toEqual({ refusal: "There is nowhere to ask the owner about loosening RDP_PASSWORD's program guard from here, so the guard is unchanged. The owner can add a program on the Secrets view." });
    expect(h.frames).toEqual([]);
});

describe("the card", () => {
    personGateCases({
        harness: h,
        call: (signal) => gate.widen(request(opt("signal", signal))),
        ran: (verdict) => !("refusal" in verdict),
        said: (verdict) => ("refusal" in verdict ? verdict.refusal : ""),
        standing: "none",
        addressedTo: OWNER,
    });
});
