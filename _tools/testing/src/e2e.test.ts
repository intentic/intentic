import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { e2eTier } from "./e2e.js";

afterEach(() => {
    unstubAllEnvs();
});

const tier = () => e2eTier("discord + whisper", { enabledBy: "INTENTIC_E2E", secrets: ["BOT_TOKEN", "SENDER_TOKEN"] });

test.each([
    ["not asked for", "", "", "sender", false, "discord + whisper"],
    ["switched off, which is not read as non-empty", "0", "", "sender", false, "discord + whisper"],
    // The nightly sets one switch for every tier at once: one given no credentials skips and says so, where the previous
    // spelling threw out of `beforeAll` and failed CI. An undefined variable reaches CI's jobs as the empty string.
    ["asked for, short of a credential", "1", "", "sender", false, "discord + whisper, stood down, no BOT_TOKEN"],
    ["asked for with everything", "true", "bot", "sender", true, "discord + whisper"],
] as const)("%s", (_what, asked, bot, sender, runs, title) => {
    stubEnv("INTENTIC_E2E", asked);
    stubEnv("BOT_TOKEN", bot);
    stubEnv("SENDER_TOKEN", sender);
    expect(tier()).toMatchObject({ runs, title });
    // Module scope runs even in a skipped file, so a credential read there has to say that is what happened.
    if (runs) {
        expect(tier().secrets.BOT_TOKEN).toBe("bot");
    } else {
        expect(() => tier().secrets.BOT_TOKEN).toThrow("read BOT_TOKEN where the tier does not run");
    }
});
