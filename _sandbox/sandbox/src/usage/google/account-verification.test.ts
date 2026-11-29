import { GoogleLoadSchema, verificationFromLoad } from "./account-verification.js";

const PAGE = "https://accounts.google.com/v3/signin/continue?plt=token&sarp=1&scc=1&flowName=GlifWebSignIn&authuser";

// Google's `loadCodeAssist` answers, trimmed to what the verdict reads, as Google gave them for two accounts of one
// sandbox on 2026-11-29: one it stopped serving until its owner verifies it, one it serves.
const WAITING = {
    allowedTiers: [{ id: "standard-tier", name: "Antigravity", isDefault: true }],
    ineligibleTiers: [
        {
            reasonCode: "VALIDATION_REQUIRED",
            reasonMessage: "Your current account is not eligible for Antigravity. Verify your account to continue.",
            tierId: "free-tier",
            validationErrorMessage: "Verify your account to continue.",
            validationUrl: PAGE,
        },
    ],
};
const SERVED = { currentTier: { id: "free-tier", name: "Antigravity" }, allowedTiers: [{ id: "free-tier" }, { id: "standard-tier" }] };

const verdict = (payload: unknown) => {
    const load = GoogleLoadSchema.safeParse(payload);
    return load.success ? verificationFromLoad(load.data) : "unparsed";
};

test("an account Google lists as ineligible for want of verification waits on its owner, at the page Google names", () => {
    expect(verdict(WAITING)).toStrictEqual({ wanted: true, url: PAGE });
});

test("an account Google names a current tier for is clear", () => {
    expect(verdict(SERVED)).toStrictEqual({ wanted: false });
});

test("an ask outranks a current tier named beside it", () => {
    expect(verdict({ ...SERVED, ...WAITING })).toStrictEqual({ wanted: true, url: PAGE });
});

test("an answer that says neither proves nothing, and neither does an ask with no page to send the owner to", () => {
    expect(verdict({ allowedTiers: [{ id: "free-tier" }] })).toBeUndefined();
    expect(verdict({ ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED" }] })).toBeUndefined();
    expect(verdict({ ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", validationUrl: "javascript:alert(1)" }] })).toBeUndefined();
    // Another reason a tier is out of reach is not this one.
    expect(verdict({ ...SERVED, ineligibleTiers: [{ reasonCode: "INELIGIBLE_ACCOUNT" }] })).toStrictEqual({ wanted: false });
});

test("a malformed tier is skipped, never read as either verdict", () => {
    expect(verdict({ currentTier: "free-tier", ineligibleTiers: "VALIDATION_REQUIRED" })).toBeUndefined();
    expect(verdict({ ineligibleTiers: [7, WAITING.ineligibleTiers[0]] })).toStrictEqual({ wanted: true, url: PAGE });
});
