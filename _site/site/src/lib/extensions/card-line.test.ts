import { cardLine } from "./card-line";

// The registry's own descriptions, as they read on 21 December 2026.
const cases: [name: string, description: string, line: string][] = [
    [
        "intentic.example",
        "The reference intentic extension — one contribution of every kind, built the way the docs say to build one.",
        "The reference intentic extension",
    ],
    [
        "intentic.deployments",
        "Deployments — container health, incidents and one-click redeploys over a connected Komodo, as a first-party intentic extension",
        "Container health, incidents and one-click redeploys over a connected Komodo",
    ],
    [
        "intentic.documentation",
        "Documentation, AI-generated, human-reviewed orientation docs for every repository and package, as a first-party intentic extension",
        "AI-generated, human-reviewed orientation docs for every repository and package",
    ],
    [
        "intentic.maintenance",
        "Maintenance, the chore book as a first-class surface: what routine upkeep each repository is owed, the evidence that decided it, and the turn that does it",
        "The chore book as a first-class surface",
    ],
    [
        "intentic.acceptance",
        "Acceptance, user stories and their acceptance criteria, walked through the running app by agents driving real browsers",
        "User stories and their acceptance criteria",
    ],
    ["intentic.issues", "Issues — the inbox of bugs your users reported, as a first-party intentic extension", "The inbox of bugs your users reported"],
    [
        "intentic.prawo",
        "Polish acts from the Sejm's ELI API and court rulings from SAOS, as an agent CLI with citations and an offline cache",
        "Polish acts from the Sejm's ELI API and court rulings from SAOS",
    ],
    [
        "intentic.e-urzad",
        "e-Urząd: EZD RP cases and documents, e-Doręczenia deliveries and proofs, and electronic-signature verification for Polish public offices, as an agent CLI, per-card MCP tools and a rail view",
        "EZD RP cases and documents, e-Doręczenia deliveries and proofs",
    ],
    [
        "intentic.workflows",
        "Workflows, designed graphs of agent sessions that each produce a declared output, and saved loop designs: design them, run them, watch the runs, and wire a release gate into CI",
        "Designed graphs of agent sessions that each produce a declared output",
    ],
    [
        "intentic.logs",
        "The sandbox debug log surface as a standalone intentic extension — terminal captures, run logs and the daemon log",
        "The sandbox debug log surface",
    ],
    [
        "intentic.feeds",
        "Watch RSS and Atom feeds and wake an automation when one publishes — an intentic extension contributing a realtime trigger source",
        "Watch RSS and Atom feeds and wake an automation when one publishes",
    ],
    ["someone.tiny", "Shows a clock.", "Shows a clock"],
];

describe("an extension card's line", () => {
    it.each(cases)("%s keeps what it does", (name, description, line) => {
        expect(cardLine(description, name)).toBe(line);
    });

    it("never runs past twelve words", () => {
        const long = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen";
        expect(cardLine(long, "a.b")).toBe("One two three four five six seven eight nine ten eleven twelve…");
    });

    it("leaves a lead that is not the extension's own name", () => {
        expect(cardLine("Fast, small viewer for logs", "someone.viewer")).toBe("Fast, small viewer for logs");
    });
});
