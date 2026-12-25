import { cardLine } from "./card-line";

// The registry's own descriptions, as they read on 21 December 2026.
const cases: [name: string, description: string, line: string][] = [
    [
        "intentic.deployments",
        "Deployments — container health, incidents and one-click redeploys over a connected Komodo, as a first-party intentic extension",
        "Container health, incidents and one-click redeploys over a connected Komodo",
    ],
    [
        "intentic.e-urzad",
        "e-Urząd: EZD RP cases and documents, e-Doręczenia deliveries and proofs, and electronic-signature verification for Polish public offices, as an agent CLI, per-card MCP tools and a rail view",
        "EZD RP cases and documents, e-Doręczenia deliveries and proofs",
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
