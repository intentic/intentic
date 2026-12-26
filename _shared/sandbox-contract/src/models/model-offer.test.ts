import { type ModelOffer, offerLines, parseModelPick, renewsInWords } from "./model-offer.js";

/* THE OFFER the Auto judge chooses from, and the reading of what it replies. Pure both ways: no catalog, no account. */

const NOW = 1_700_000_000_000;
const SECONDS = NOW / 1000;

const OFFER: ModelOffer = {
    models: [
        { provider: "claude", model: "claude-opus-5", label: "Opus 5", efforts: ["low", "medium", "high", "max"], note: "Deep reasoning." },
        { provider: "claude", model: "claude-haiku-4-5", label: "Haiku 4.5", efforts: ["low", "medium"] },
        { provider: "codex", model: "gpt-5", label: "GPT-5", efforts: [] },
    ],
    accounts: {
        claude: [
            {
                id: "work",
                label: "work@studio",
                windows: [
                    { short: "5h", left: 38, resetsAt: SECONDS + 2 * 3600 },
                    { short: "wk", left: 61 },
                ],
            },
            { id: "personal", windows: [] },
        ],
        codex: [],
    },
};

test("the offer says of each model and account only what is known", () => {
    expect(offerLines(OFFER, NOW)).toEqual([
        "Models you may choose:",
        "- claude:claude-opus-5 — Opus 5. Deep reasoning. Effort: low, medium, high, max.",
        "- claude:claude-haiku-4-5 — Haiku 4.5. Effort: low, medium.",
        "- codex:gpt-5 — GPT-5.",
        "",
        "Accounts that can pay, and how much allowance each has left:",
        "- claude:",
        "  - work (work@studio) — 5h: 38% left (renews in about 2h), wk: 61% left",
        // Never measured is its own answer: reading it as empty would bench an account that may be entirely free.
        "  - personal — allowance never measured",
        "- codex: no named account; this provider resolves its own.",
    ]);
});

test("a reset is phrased relatively, and coarsely at every scale", () => {
    expect([30, 25 * 60, 5 * 3600, 4 * 86_400].map((ahead) => renewsInWords(SECONDS + ahead, NOW))).toEqual(["any moment", "in about 25 min", "in about 5h", "in about 4 days"]);
});

const HAIKU = { provider: "claude", model: "claude-haiku-4-5" };

test.each([
    ["the three keyed lines", "model: claude:claude-opus-5\neffort: high\naccount: work", { provider: "claude", model: "claude-opus-5", effort: "high", account: "work" }],
    ["through the wrappers a model reaches for anyway", "```\n- model: `claude:claude-haiku-4-5`\n- Effort: LOW\n```", { ...HAIKU, effort: "low" }],
    ["the first answer, a later line being commentary", "model: claude:claude-haiku-4-5\nmodel: claude:claude-opus-5", HAIKU],
    // The caller steps to the next rung rather than running an id no provider has.
    ["a model not on the list as no pick", "model: claude:claude-sonnet-9", undefined],
    ["prose as no pick", "Opus, obviously", undefined],
    // Refinements, not the choice: the turn's own defaults answer for them.
    ["a model whose effort and account are not offered, without them", "model: claude:claude-haiku-4-5\neffort: max\naccount: nobody", HAIKU],
    ["an account of another provider as none", "model: codex:gpt-5\naccount: work", { provider: "codex", model: "gpt-5" }],
])("a reply is read back against the offer: %s", (_name, reply, pick) => {
    expect(parseModelPick(reply, OFFER).pick).toEqual(pick);
});
