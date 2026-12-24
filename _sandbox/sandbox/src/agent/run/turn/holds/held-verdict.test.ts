import type { AccountUsage, ProviderRefusal, TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, GOOGLE_GEMINI_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { sendableAt } from "../../../../conversations/actor/limit-booking.js";
import { ACCOUNTS_ALL } from "../../../../secrets/credential-reach.js";
import { claudeLimitRefusal, claudeReading } from "../../../providers/claude/claude-usage.testing.js";
import { heldFleet, PROMPT } from "./held-fleet.testing.js";

/* WHEN AND WHERE A SPENT ALLOWANCE'S HELD TURN GOES is read against the records at every pass (held-verdict.ts), never
   kept as an instant and reconciled after the fact. 2026-11-08: a conversation refused on Google's Gemini pool kept the
   instant the refusal named, "Resets in 152h", after an account that could serve Gemini was back, until a paced re-time
   pass came round; a booked move waited behind the account it had been booked onto once that was spent too. */

const NOW = 1_800_000_000_000;
const REFUSED_AT = NOW - 120_000;
// The instant the refusal named: six days out.
const FAR = NOW / 1000 + 152 * 3_600;
const MODEL = "gemini-3-flash";
const GEMINI = { agent: "gemini", harness: "native" } as const;

const geminiPool = (utilization: number, measuredAt: number): AccountUsage => ({
    groups: allowanceGroups([
        {
            group: { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } },
            label: "Gemini models",
            periodSeconds: 604_800,
            utilization,
            resetsAt: FAR,
        },
    ]),
    measuredAt,
});
// Read before the refusal, so the refusal stands over it; and read since, with room in the Gemini pool, which answers it.
const SPENT: TranslatorAccount = { name: "old.json", label: "old@example.com", usage: geminiPool(30, REFUSED_AT - 60_000) };
const BACK: TranslatorAccount = { name: "new.json", label: "new@example.com", usage: geminiPool(20, NOW - 10_000) };
const STILL_SPENT: TranslatorAccount = { name: "new.json", label: "new@example.com", usage: geminiPool(100, NOW - 10_000) };
// Google's refusal names no account: the translator chose one, and nothing says which.
const REFUSAL: ProviderRefusal = { at: REFUSED_AT, kind: "limit", message: "Resets in 152h", model: MODEL, resetsAt: FAR };

// Refused on the Gemini pool beside `other`, and held for `reopensAt`; on `account` where one is named.
const refusedBeside = async (other: TranslatorAccount, { account, reopensAt = FAR }: { readonly account?: string; readonly reopensAt?: number } = {}) => {
    const at = await heldFleet({ settings: { turnBreaks: { limit: "resend" } }, gemini: [SPENT, other], refusals: { gemini: [REFUSAL] } });
    const input = { conversationId: "c1", prompt: PROMPT, ...GEMINI, model: MODEL, ...(account === undefined ? {} : { account }) };
    const frame = { kind: "error", code: "rate_limit", message: "Resets in 152h", held: { ran: true }, resetsAt: reopensAt, autoResume: "scheduled" } as const;
    await at.strand({ input, reason: "limit", ran: true, reopensAt }, REFUSED_AT, frame);
    return at;
};
const next = (at: Awaited<ReturnType<typeof heldFleet>>) => at.agents.get("c1")?.next;
const sentAs = (at: Awaited<ReturnType<typeof heldFleet>>) => at.started.map((turn) => [turn.agent, turn.account, turn.model]);

describe("a timed spent-allowance hold, read against the records at every pass", () => {
    it("goes at the very pass that reads an account back that can serve its model", async () => {
        const at = await refusedBeside(BACK);
        await at.tick(NOW);
        expect(sentAs(at)).toEqual([["gemini", undefined, MODEL]]);
        expect(at.held()).toMatchObject({ fired: true, reopensAt: FAR });
    });

    // The card's `next` is the rule over the reading the pass left on the hold, so what it says is what the pass does.
    it("goes at the wall every account still stands behind, not at the refusal's sooner word, and its card says so", async () => {
        const sooner = NOW / 1000 + 3_600;
        const at = await refusedBeside(STILL_SPENT, { reopensAt: sooner });
        // Before any pass has read it, the card says what the refusal said.
        expect(next(at)).toEqual({ kind: "rerun", at: sendableAt(sooner) });
        // Past the reset the records named, the wall is gone from them; the grace after it is still waited out.
        for (const pass of [NOW, sendableAt(sooner), FAR * 1000 + 1_000]) {
            await at.tick(pass);
            expect(at.started).toEqual([]);
            expect(next(at)).toEqual({ kind: "rerun", at: sendableAt(FAR) });
        }
        expect(at.agents.get("c1")?.limitResetsAt).toBe(FAR);
        await at.tick(sendableAt(FAR));
        expect(sentAs(at)).toEqual([["gemini", undefined, MODEL]]);
    });

    // Where it goes is one account's to say, by whoever named it: it waits for that one, whatever another can serve.
    it.each(["its conversation", "a person's pick on the card", "a person's pick made while the turn ran"])("waits for the reopen of the account %s names", async (namedBy) => {
        const at = await refusedBeside(BACK, namedBy === "its conversation" ? { account: SPENT.name } : {});
        if (namedBy === "a person's pick on the card") {
            expect(at.conversations.send("c1", { kind: "held-repointed", account: SPENT.name, carry: true }).reply).toBe(true);
        }
        if (namedBy === "a person's pick made while the turn ran") {
            await at.agents.pick("c1", { ...GEMINI, account: SPENT.name }, NOW - 5_000);
        }
        await at.tick(NOW);
        expect(at.started).toEqual([]);
        expect(next(at)).toEqual({ kind: "rerun", at: sendableAt(FAR) });
    });

    /* A pick made while the turn still ran re-pointed no hold, since there was none yet: it stands on the conversation
       (`agent.pick`, standing-pick.ts), and the hold the turn leaves is read by it. */
    it("goes at once on the account such a pick names, as the person's, though the one it was refused on is still spent", async () => {
        const at = await refusedBeside(BACK, { account: SPENT.name });
        await at.agents.pick("c1", { ...GEMINI, account: BACK.name }, NOW - 5_000);
        await at.tick(NOW);
        expect(sentAs(at)).toEqual([["gemini", BACK.name, MODEL]]);
        expect(at.started[0]?.accountPicked).toBe(true);
    });

    // Another provider says where it goes, not when: a pick is never a press.
    it("keeps its instant under a pick of another provider, and goes there at it", async () => {
        const at = await refusedBeside(STILL_SPENT);
        await at.agents.pick("c1", { agent: "codex", harness: "native", model: "gpt-6" }, NOW - 5_000);
        await at.tick(NOW);
        expect(at.started).toEqual([]);
        await at.tick(sendableAt(FAR));
        expect(sentAs(at)).toEqual([["codex", undefined, "gpt-6"]]);
    });
});

/* A BOOKED MOVE GOES WHERE THERE IS ROOM NOW. The owner's `move` answer books the move at the failure, onto the account
   with room then; the account it goes onto is read again at every pass, so one spent since is passed over for another
   with room, and with none left the hold waits on its own account as a held turn does. */
describe("a booked move whose account is spent since it was booked", () => {
    // Real time: where a move goes is judged by the clock the placement itself reads.
    const T = Math.floor(Date.now() / 1000) * 1000;
    const A_REOPEN = T / 1000 + 3 * 3_600;
    const B_REOPEN = T / 1000 + 5 * 3_600;

    // acct-a refused the turn; acct-b, the account the move was booked onto, refused another since; and acct-c too, where
    // `roomless`.
    const movedToB = async (roomless: boolean) => {
        const spentC = roomless ? [claudeLimitRefusal({ account: "acct-c", resetsAt: B_REOPEN, at: T - 60_000 })] : [];
        const at = await heldFleet({
            settings: { turnBreaks: { limit: "move" } },
            claude: ["acct-a", "acct-b", "acct-c"],
            usage: {
                "acct-b": claudeReading({ five_hour: { utilization: 100, resetsAt: B_REOPEN } }, T - 90_000),
                "acct-c": claudeReading({ five_hour: { utilization: roomless ? 100 : 10, resetsAt: B_REOPEN } }, T - 90_000),
            },
            refusals: {
                claude: [
                    claudeLimitRefusal({ account: "acct-a", resetsAt: A_REOPEN, at: T - 120_000 }),
                    claudeLimitRefusal({ account: "acct-b", resetsAt: B_REOPEN, at: T - 60_000 }),
                    ...spentC,
                ],
            },
            over: { accountReach: async () => ACCOUNTS_ALL },
        });
        const input = { conversationId: "c1", prompt: PROMPT, agent: "claude", harness: "native", account: "acct-a" } as const;
        await at.strand({ input, reason: "limit", sessionId: "s-1", ran: true, reopensAt: A_REOPEN, move: { account: "acct-b", carry: true } }, T - 120_000, {
            kind: "error",
            code: "rate_limit",
            message: "spent",
            held: { ran: true, moving: "acct-b" },
            autoResume: "scheduled",
        });
        // Before any pass has read it, the card says what the failure booked.
        expect(next(at)).toMatchObject({ kind: "rerun", onto: "acct-b" });
        await at.tick(T);
        return at;
    };

    it("goes onto another account with room, with the session the move carries", async () => {
        const at = await movedToB(false);
        expect(at.started.map((turn) => [turn.account, turn.sessionId])).toEqual([["acct-c", "s-1"]]);
    });

    it("waits on its own account's reopen where no account has room, and its card says so", async () => {
        const at = await movedToB(true);
        expect(at.started).toEqual([]);
        expect(next(at)).toEqual({ kind: "rerun", at: sendableAt(A_REOPEN) });
    });
});
