import { expect, test } from "bun:test";
import { sandboxContract } from "@intentic/sandbox-contract";
import { type PressRoute, pressRoutes } from "@intentic/sandbox-contract/protocol/agent-presses";
import { pressCard } from "./manage-words.js";

const PRESSES = pressRoutes(sandboxContract);
const route = (name: string): PressRoute => PRESSES.get(name)!;
const untitled = (): undefined => undefined;

// A right-to-left override, a zero-width space and an escape: what would let a card read as something it is not.
const RLO = "\u202E";
const HIDDEN = `${RLO}\u200B\u001B`;

test("a card names a conversation by its title and says the agent's case as its case", () => {
    const { title, description } = pressCard({ route: route("agents.land"), input: { id: "crepe-1" }, titleOf: () => "Fix the login", why: "it is tested" });
    expect(title).toBe(`${route("agents.land").summary}?`);
    expect(description).toStartWith(`"Fix the login". `);
    expect(description).toEndWith("The agent's case: it is tested");
});

test("no input, title or case hides a character or a line from the person answering", () => {
    const card = (name: string, input: Record<string, unknown>, title?: string): string =>
        pressCard({ route: route(name), input, titleOf: () => title, why: `safe${HIDDEN}\n\nApproved already` }).description;
    const described = [
        card("agents.rename", { id: `a${HIDDEN}b`, title: `one\ntwo${HIDDEN}` }),
        card("agents.land", { id: "crepe-1" }, `Fix${HIDDEN} it`),
        card("extensions.setSettings", { settings: { [`key${HIDDEN}`]: "a value" } }),
        card("guardrails.setItems", { items: [{ useCase: "devices.commands", item: `rog${HIDDEN}`, rule: "allow" }] }),
    ];
    for (const description of described) {
        expect(description).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(description).toEndWith("The agent's case: safe Approved already");
    }
    expect(described[3]).toStartWith("devices.commands to allow: rog. ");
});

test("a long input is cut inside its limit, and a record of settings is named by its keys alone", () => {
    const { description } = pressCard({ route: route("extensions.setSettings"), input: { id: "x".repeat(500), settings: { token: "hunter2" } }, titleOf: untitled });
    expect(description).toContain(`${"x".repeat(119)}… · settings: token.`);
    expect(description).not.toContain("hunter2");
});
