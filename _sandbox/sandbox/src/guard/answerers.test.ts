import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { answerersOf } from "./answerers.js";

// Who may answer a card addressed to somebody, read off its own frame. That every gate's card, live or put back after a
// restart, asks this is guard/person-gate.testing.ts.

const OWNER = { email: "Owner@corp.com", tier: "owner" } as const;
const EVE = { email: "eve@corp.com", tier: "maintainer" } as const;
const permission = (toolName: string): AgentEvent => ({ kind: "permission", requestId: "r-1", toolName });

test.each([
    ["secrets.hosts", "loosen a secret's host guard"],
    ["secrets.programs", "loosen a secret's program guard"],
])("a loosened guard (%s) is the bound owner's alone, whatever the case of their address", (toolName, may) => {
    const mayAnswer = answerersOf(permission(toolName), "owner@corp.com");
    expect(mayAnswer?.(OWNER)).toBeUndefined();
    expect(mayAnswer?.(EVE)).toBe(`Only the owner (owner@corp.com) can ${may}.`);
    expect(mayAnswer?.(undefined)).toBe(`Only the owner (owner@corp.com) can ${may}.`);
});

test("money is the bound owner's alone, and with no owner on record its one person answers", () => {
    const offer: AgentEvent = {
        kind: "payment_offer",
        requestId: "r-1",
        offer: { url: "https://api.example.com/x", payTo: "0x1", network: "eip155:8453", asset: "0x2", assetName: "USDC", amountUsd: "0.10", spentTodayUsd: "0", dailyCapUsd: "5" },
    };
    expect(answerersOf(offer, "owner@corp.com")?.(EVE)).toBe("Only the owner (owner@corp.com) can approve a payment from this sandbox's wallet.");
    expect(answerersOf(offer, undefined)?.(undefined)).toBeUndefined();
});

test("a credential is released by the approvers its card names, signed in, and by nobody else, the owner included", () => {
    const mayAnswer = answerersOf(
        { kind: "credential_offer", requestId: "r-1", offer: { subject: "DATABASE_URL", kind: "secret", lane: "shell", approvers: ["bob@corp.com", "ada@corp.com"], scope: "use" } },
        "owner@corp.com",
    );
    expect(mayAnswer?.({ email: "Ada@corp.com" })).toBeUndefined();
    expect(mayAnswer?.(OWNER)).toBe('Only bob@corp.com or ada@corp.com can release "DATABASE_URL".');
    expect(mayAnswer?.(undefined)).toBe('Only bob@corp.com or ada@corp.com can release "DATABASE_URL", and this request carries no signed-in identity.');
});

test("any other card is anybody's who sees it", () => {
    expect(answerersOf(permission("Bash"), "owner@corp.com")).toBeUndefined();
    expect(answerersOf({ kind: "question", requestId: "r-1", questions: [] }, "owner@corp.com")).toBeUndefined();
});
