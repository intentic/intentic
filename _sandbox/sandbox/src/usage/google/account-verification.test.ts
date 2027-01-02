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
// A paid account can be served on its standard tier while its unused free tier still carries a validation challenge.
const PAID_SERVED = {
    ...WAITING,
    currentTier: { id: "standard-tier", name: "Antigravity" },
    paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
};

const verdict = (payload: unknown) => {
    const load = GoogleLoadSchema.safeParse(payload);
    return load.success ? verificationFromLoad(load.data) : "unparsed";
};

const TIER = WAITING.ineligibleTiers[0];
const ASKED = { wanted: true, url: PAGE } as const;
const FREE = { wanted: false, freeTier: true } as const;
const PAID = { wanted: false, freeTier: false } as const;

test.each<[string, unknown, ReturnType<typeof verdict>]>([
    ["ineligible for want of verification", WAITING, ASKED],
    ["served on the free tier", SERVED, FREE],
    ["an ask for the current tier", { ...SERVED, ...WAITING }, ASKED],
    ["an ask for another tier beside the current one", PAID_SERVED, PAID],
    ["a paid plan on a free base tier", { ...SERVED, paidTier: PAID_SERVED.paidTier }, PAID],
    ["a free option beside an active standard tier", { ...SERVED, currentTier: PAID_SERVED.currentTier }, PAID],
    ["another reason a tier is out of reach", { ...SERVED, ineligibleTiers: [{ reasonCode: "INELIGIBLE_ACCOUNT" }] }, FREE],
    ["neither said", { allowedTiers: [{ id: "free-tier" }] }, undefined],
    ["an ask with no page", { ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED" }] }, undefined],
    [
        "an ask with a page that is no web page",
        { ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", validationUrl: "javascript:alert(1)" }] },
        undefined,
    ],
    ["malformed tiers", { currentTier: "free-tier", ineligibleTiers: "VALIDATION_REQUIRED" }, undefined],
    ["a malformed tier beside the ask", { ineligibleTiers: [7, TIER] }, ASKED],
])("%s", (_name, payload, expected) => {
    expect(verdict(payload)).toStrictEqual(expected);
});
