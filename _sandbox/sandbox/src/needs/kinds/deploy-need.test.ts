import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { ORPCError } from "@orpc/server";
import { memoryGrants } from "../../grants/grants.js";
import { addStackSecrets, stackGrantFor, stackGrants } from "../../secrets/stack-grants/stack-grants.js";
import { deployNeed } from "./deploy-need.js";

// A managed stack let receive some secrets: the agent asks by repository, stack, computer and names, the card shows
// which of them the stack holds already, and only a person signed in who holds the Secrets right may press it, which grants
// exactly what the card showed. The grants are memory here.

const WEB = { repo: "shop", stack: "web", device: "rog" };
// `held`: what web on rog may receive already.
const harness = (held: readonly string[] = [], gated: readonly string[] = []) => {
    const grants = memoryGrants(undefined, held.length === 0 ? [] : [{ kind: "stack", ...WEB, secrets: [...held] }]);
    const kind = deployNeed({
        device: async (device) => {
            if (device !== "rog") {
                throw new ORPCError("BAD_REQUEST", { message: `"${device}" is not a computer paired with this sandbox: name one by its device card's id, as Devices lists it.` });
            }
            return { hostname: "rog-desktop" };
        },
        grantFor: (ref) => stackGrantFor(grants, ref),
        gated: async () => gated,
        grant: (ref, secrets, by) => addStackSecrets(grants, ref, secrets, by),
    });
    return { kind, grants };
};

const context = { conversationId: "conv-1", standing: undefined };
const ASK = { kind: "deploy" as const, repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL", "API_TOKEN", "DB_URL"] };

const needOf = (secrets: string[]): Need => ({
    id: "need-1",
    conversationId: "conv-1",
    subject: { kind: "deploy", ...WEB, secrets, ungranted: secrets },
    title: "",
    status: "open",
    createdAt: 1,
    updatedAt: 1,
});

describe("deployNeed", () => {
    // (2026-12-28) Each secret more a running stack read came back as a card, and every one was approved.
    it("is routine for a stack that already receives some, never its first and never a secret kept for an approver", async () => {
        const { kind, grants } = harness(["API_TOKEN"], ["PAYROLL_KEY"]);
        expect(await kind.routine?.(needOf(["DB_URL"]))).toBe(true);
        expect(await kind.routine?.(needOf(["DB_URL", "PAYROLL_KEY"]))).toBe(false);
        expect(await harness().kind.routine?.(needOf(["DB_URL"]))).toBe(false);
        expect(await kind.answer(needOf(["DB_URL"]), { kind: "approve" }, { email: undefined, guardrails: true })).toMatchObject({ status: "met" });
        expect((await stackGrants(grants))[0]).toMatchObject({ secrets: ["API_TOKEN", "DB_URL"] });
    });

    it("raises a card naming the computer and every name asked, the ones not granted yet marked", async () => {
        const { kind } = harness(["API_TOKEN"]);
        expect(await kind.resolve(ASK, context)).toEqual({
            kind: "raise",
            subject: { kind: "deploy", repo: "shop", stack: "web", device: "rog", deviceName: "rog-desktop", secrets: ["API_TOKEN", "DB_URL"], ungranted: ["DB_URL"] },
            title: "Let web on rog receive the secret DB_URL",
        });
    });

    it("is met at once when the grant on file covers them, and refuses a computer this sandbox is not paired with", async () => {
        const { kind } = harness(["API_TOKEN", "DB_URL"]);
        expect(await kind.resolve(ASK, context)).toEqual({ kind: "met", message: `"web" on "rog" may receive API_TOKEN, DB_URL.` });
        expect(await kind.resolve({ ...ASK, device: "omen" }, context)).toEqual({
            kind: "refused",
            code: "invalid_device",
            message: `Nothing was asked: "omen" is not a computer paired with this sandbox: name one by its device card's id, as Devices lists it.`,
        });
    });

    it("grants what the card showed only on the press of someone signed in who holds the Secrets right, and is then met", async () => {
        const { kind, grants } = harness();
        const resolved = await kind.resolve(ASK, context);
        if (resolved.kind !== "raise") {
            throw new Error(`expected a card, got ${resolved.kind}`);
        }
        const need: Need = { id: "need-1", conversationId: "conv-1", subject: resolved.subject, title: resolved.title, status: "open", createdAt: 1, updatedAt: 1 };

        expect(await kind.answer(need, { kind: "approve" }, { email: "agent@example.com" })).toEqual({
            refused: "Only someone who manages this sandbox's secrets, signed in, can let a stack receive them.",
        });
        expect(await stackGrants(grants)).toEqual([]);
        expect(await kind.check(need)).toBeUndefined();

        expect(await kind.answer(need, { kind: "approve" }, { email: "owner@example.com", keepsSecrets: true })).toEqual({
            status: "met",
            result: `"web" on "rog" may receive API_TOKEN, DB_URL.`,
            use: ["Deploy it again (the Deployments extension's deploy_environment): this sandbox now fills them into its .env."],
        });
        expect(await stackGrants(grants)).toEqual([
            { repo: "shop", stack: "web", device: "rog", secrets: ["API_TOKEN", "DB_URL"], grantedBy: "owner@example.com", grantedAt: expect.any(String) },
        ]);
        expect(await kind.check(need)).toMatchObject({ result: `"web" on "rog" may receive API_TOKEN, DB_URL.` });
        expect(kind.key(need.subject)).toBe("shop:web:rog:API_TOKEN,DB_URL");
    });
});
