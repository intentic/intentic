import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { type AppDeclaration, appSteps } from "../../environment/apps/apps.js";
import type { ToolStanding } from "../../environment/environment.js";
import type { Answered, Resolved } from "../need-kinds.js";
import { environmentNeed } from "./environment-need.js";

// A tool in the image: filed as a draft at once, approved one tool at a time, met once the running container was built
// with it, and declined when it was turned down somewhere else. Where the tool stands is environment.ts's answer
// (toolStanding, covered with real files in approvals-lifecycle.integration.test.ts); this pins what the card does
// with each answer.

// What the fake deps answer, set per test: where the tool stands, why filing fails, an app's declaration, and every
// set of steps filed.
interface HarnessState {
    standing: ToolStanding;
    problem: string | undefined;
    declared: AppDeclaration | undefined;
    proposed: string[];
}

const harness = () => {
    const calls: string[] = [];
    const state: HarnessState = {
        standing: "pending",
        problem: undefined,
        declared: undefined,
        proposed: [],
    };
    const kind = environmentNeed({
        propose: async (tool, steps) => {
            calls.push(`propose ${tool}`);
            state.proposed.push(steps);
            return state.problem === undefined ? { file: `${tool}.Dockerfile` } : { problem: state.problem };
        },
        approve: async (tool) => {
            calls.push(`approve ${tool}`);
            return { hash: "overlay-hash-1" };
        },
        reject: async (tool) => {
            calls.push(`reject ${tool}`);
        },
        standing: async () => state.standing,
        composedHash: async () => "overlay-hash-now",
        declareApp: async (manager, name, conversationId) => {
            calls.push(`declare ${manager} ${name} for ${conversationId}`);
        },
        appDeclaration: async () => state.declared,
        removeApp: async (name) => {
            calls.push(`remove ${name}`);
            state.declared = undefined;
        },
    });
    return { kind, calls, state };
};

const needOf = (subject: Need["subject"]): Need => ({ id: "need-1", conversationId: "conv-1", subject, title: "", status: "open", createdAt: 1, updatedAt: 1 });
const context = { conversationId: "conv-1", standing: undefined };

describe("environment need", () => {
    it("files the steps and raises a card, or refuses with why the steps cannot be proposed", async () => {
        const { kind, state } = harness();
        expect(await kind.resolve({ kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg\n" }, context)).toEqual({
            kind: "raise",
            title: "Add ffmpeg to the sandbox image",
            subject: { kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg" },
        });
        state.problem = "only RUN and ENV lines may be proposed";
        expect(await kind.resolve({ kind: "environment", tool: "x", steps: "COPY . /" }, context)).toEqual({
            kind: "refused",
            code: "invalid_steps",
            message: "Nothing was proposed: only RUN and ENV lines may be proposed.",
        });
    });

    it("moves an approved tool to working with the overlay it was approved into, and meets it once the container was built from it", async () => {
        const { kind, state } = harness();
        const need = needOf({ kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg" });
        const answered = await kind.answer(need, { kind: "approve" }, { email: "owner@acme.dev" });
        expect(answered).toEqual({ status: "working", subject: { kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg", approvedHash: "overlay-hash-1" } });
        const approved = needOf("subject" in answered && answered.subject !== undefined ? answered.subject : need.subject);
        state.standing = "approved";
        expect(await kind.check(approved)).toBeUndefined();
        state.standing = "built";
        expect(await kind.check(approved)).toEqual({
            result: "ffmpeg is in the sandbox image now: this container was rebuilt with it.",
            use: ["Use ffmpeg directly; nothing needs installing again."],
        });
    });

    it("waits while the draft is pending, and is declined once the tool was turned down somewhere else", async () => {
        const { kind, state } = harness();
        const need = needOf({ kind: "environment", tool: "ffmpeg", steps: "RUN true" });
        expect(await kind.check(need)).toBeUndefined();
        state.standing = "gone";
        expect(await kind.check(need)).toEqual({ gone: expect.stringContaining("ffmpeg was turned down or taken out on the Environment card") });
    });

    // The card's Approve pressed after the Environment card already answered: it catches up rather than refusing.
    it.each<[string, ToolStanding, Answered]>([
        ["approved elsewhere: working, carrying the overlay composed now", "approved", { status: "working", subject: { kind: "environment", tool: "ffmpeg", steps: "RUN true", approvedHash: "overlay-hash-now" } }],
        ["already built: met", "built", { status: "met", result: "ffmpeg is in the sandbox image now: this container was rebuilt with it.", use: ["Use ffmpeg directly; nothing needs installing again."] }],
        ["turned down elsewhere: declined", "gone", { status: "declined", result: expect.stringContaining("turned down or taken out") }],
    ])("an Approve on a tool %s, without approving a draft that is not there", async (_case, standing, expected) => {
        const { kind, state, calls } = harness();
        state.standing = standing;
        expect(await kind.answer(needOf({ kind: "environment", tool: "ffmpeg", steps: "RUN true" }), { kind: "approve" }, { email: "owner@acme.dev" })).toEqual(expected);
        expect(calls).toEqual([]);
    });

    it("drops the draft when declined", async () => {
        const { kind, calls } = harness();
        await kind.declined?.(needOf({ kind: "environment", tool: "ffmpeg", steps: "RUN true" }));
        expect(calls).toEqual(["reject ffmpeg"]);
    });

    describe("an app installed by name", () => {
        const GIMP = appSteps("apt", "gimp").trim();

        it("files the steps the daemon writes for it, marks the ledger, and raises the same card", async () => {
            const { kind, calls, state } = harness();
            expect(await kind.resolve({ kind: "environment", tool: "gimp", app: "apt" }, context)).toEqual({
                kind: "raise",
                title: "Add gimp to the sandbox image",
                subject: { kind: "environment", tool: "gimp", steps: GIMP, app: "apt" },
            });
            expect(state.proposed).toEqual([appSteps("apt", "gimp")]);
            expect(calls).toEqual(["propose gimp", "declare apt gimp for conv-1"]);
        });

        it("proposes nothing for a name apt would not take, for steps sent beside it, or when filing fails", async () => {
            const { kind, calls, state } = harness();
            expect(await kind.resolve({ kind: "environment", tool: "org.gnome.Calculator", app: "apt" }, context)).toMatchObject({ kind: "refused", code: "invalid" });
            expect(await kind.resolve({ kind: "environment", tool: "gimp", app: "apt", steps: "RUN true" }, context)).toMatchObject({ kind: "refused", code: "invalid" });
            expect(await kind.resolve({ kind: "environment", tool: "gimp", remove: true }, context)).toMatchObject({ kind: "refused", code: "invalid" });
            expect(calls).toEqual([]);
            state.problem = "the disk is full";
            expect(await kind.resolve({ kind: "environment", tool: "gimp", app: "apt" }, context)).toMatchObject({ kind: "refused", code: "invalid_steps" });
            // Not marked: nothing was proposed, so the drafter is still free to earn it.
            expect(calls).toEqual(["propose gimp"]);
        });

        it.each<[string, AppDeclaration | undefined, Resolved, string[]]>([
            ["not declared: met, nothing to take out", undefined, { kind: "met", message: expect.stringContaining("not among the sandbox image's steps") }, []],
            ["only proposed: withdrawn on the spot", { standing: "proposed", steps: GIMP, app: true }, { kind: "met", message: expect.stringContaining("proposal is withdrawn") }, ["remove gimp"]],
            ["approved: a card to take it out", { standing: "approved", steps: GIMP, app: true }, { kind: "raise", title: "Take gimp out of the sandbox image", subject: { kind: "environment", tool: "gimp", steps: GIMP, app: "apt", remove: true } }, []],
            ["written by hand: the Environment card's", { standing: "approved", steps: "RUN true", app: false }, { kind: "refused", code: "not_an_app", message: expect.stringContaining("Remove from environment") }, []],
        ])("removing one %s", async (_case, declared, expected, removed) => {
            const { kind, calls, state } = harness();
            state.declared = declared;
            expect(await kind.resolve({ kind: "environment", tool: "gimp", app: "apt", remove: true }, context)).toEqual(expected);
            expect(calls).toEqual(removed);
        });

        it("takes approved steps out once the removal is approved, keeps them when it is declined, and is its own question", async () => {
            const { kind, calls, state } = harness();
            const removal = needOf({ kind: "environment", tool: "gimp", steps: GIMP, app: "apt", remove: true });
            state.declared = { standing: "approved", steps: GIMP, app: true };
            expect(await kind.check(removal)).toBeUndefined();
            await kind.declined?.(removal);
            expect(calls).toEqual([]);
            expect(await kind.answer(removal, { kind: "approve" }, { email: "owner@acme.dev" })).toEqual({
                status: "met",
                result: "gimp is out of the sandbox image's steps: the next rebuild leaves it out.",
                use: ["Install gimp again with `environment install gimp` if it is needed after all."],
            });
            expect(calls).toEqual(["remove gimp"]);
            expect(await kind.check(removal)).toMatchObject({ result: expect.stringContaining("out of the sandbox image's steps") });
            expect(kind.key(removal.subject)).toBe("remove:gimp");
            expect(kind.key({ kind: "environment", tool: "gimp", steps: GIMP, app: "apt" })).toBe("gimp");
        });
    });
});
