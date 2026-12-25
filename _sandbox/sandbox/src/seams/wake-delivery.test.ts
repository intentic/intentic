import { fakeTurns } from "./turn-starter.testing.js";
import { deliverWake } from "./wake-delivery.js";

const PROFILE = { agent: "claude", model: "opus" } as const;

// The turn it opens is tainted by what it carries, and says the sandbox spoke it, so no reader shows the sandbox's words
// as the owner's. It names no session: the conversation's admission decides it (turn-admission.integration.test.ts).
test("a wake opens a turn on its profile, tainted by what is outside in it, spoken by the sandbox and what in it sent it", async () => {
    const fake = fakeTurns();
    await deliverWake(fake, { conversationId: "conv-1", prompt: "Watch fired", voice: "sandbox", profile: PROFILE, outside: "watch-fetch", errand: "land-breakage", source: "land-breakage" });
    await deliverWake(fake, { conversationId: "conv-1", prompt: "Child done", voice: "agent", profile: PROFILE });
    expect(fake.started).toEqual([
        { ...PROFILE, conversationId: "conv-1", prompt: "Watch fired", errand: "land-breakage", speaker: { kind: "sandbox", source: "land-breakage" }, outsideWake: "watch-fetch" },
        { ...PROFILE, conversationId: "conv-1", prompt: "Child done" },
    ]);
});
