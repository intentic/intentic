import { sandboxContract } from "../index.js";
import { pressRoutes } from "./agent-presses.js";

// The editor's own actions an agent may press for a person (route-meta.ts `AgentPress`): one gate settles all of them, so
// which ones there are, and what each is told apart by, is held here.

const presses = pressRoutes(sandboxContract);

test("each says in its route's own words what it does, since that is all its card has", () => {
    for (const { name, summary, description } of presses.values()) {
        expect([name, summary.length > 0, description.length > 0]).toEqual([name, true, true]);
    }
});

test("what stops an agent, who may do what and a secret's value are no action here; several guardrail answers at once are a card", () => {
    const kept = ["access", "approvals", "arrivals", "guardrails", "members", "needs", "passkeys", "phoneRules", "privacy", "safety", "seal", "secrets", "stackGrants"];
    const groups = [...presses.values()].filter(({ name }) => kept.includes(name.split(".")[0] ?? ""));
    expect(groups.map(({ name, press }) => [name, press])).toEqual([["guardrails.setItems", "card"]]);
});

test("deleting for good and pairing a device are a card each time", () => {
    const cards = ["agents.discard", "agents.purge", "automations.remove", "extensions.remove", "peers.pairHost", "peers.pairPhone", "peers.pairBrowser", "peers.removeHost", "sandboxMoves.start", "secondHost.name"];
    expect(cards.map((name) => [name, presses.get(name)?.press])).toEqual(cards.map((name) => [name, "card"]));
});

test("reads a request as its route does, wherever each input travels, and says what was wrong with one it cannot", () => {
    const paired = presses.get("peers.pairRunner");
    expect(paired?.inputs.map(({ name, in: where, required }) => [name, where, required])).toEqual([["id", "query", true]]);
    expect(paired?.read({ path: {}, query: { id: "build" }, body: {} })).toEqual({ input: { id: "build" } });
    const enabled = presses.get("automations.setEnabled");
    expect(enabled?.inputs.map(({ name, in: where }) => [name, where])).toEqual([["id", "path"], ["enabled", "body"]]);
    expect(enabled?.read({ path: { id: "nightly" }, query: {}, body: { enabled: true } })).toEqual({ input: { id: "nightly", enabled: true } });
    expect(enabled?.read({ path: { id: "nightly" }, query: {}, body: { enabled: "perhaps" } })).toMatchObject({ issues: [{ path: ["enabled"] }] });
    // The path names what is acted on, whatever the body says.
    expect(enabled?.read({ path: { id: "nightly" }, query: {}, body: { id: "other", enabled: true } })).toEqual({ input: { id: "nightly", enabled: true } });
});
