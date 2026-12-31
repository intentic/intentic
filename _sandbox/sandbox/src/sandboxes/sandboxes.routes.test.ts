import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { fleetWithheld, homeCreator } from "./sandboxes.routes.js";

// The fleet CLI's routes answer for the turn that calls them, not for the sandbox: a turn whose role or people were
// not given the owner's account is refused, while a shell no planned turn owns keeps the card-per-create it always had.
test("a turn kept from the fleet card is refused by its name; one granted it, or no planned turn at all, goes on to the gate", () => {
    expect(fleetWithheld("fleet", { granted: ["github"] })).toContain('"fleet" card');
    expect(fleetWithheld("fleet", { granted: ["github", "fleet"] })).toBeUndefined();
    expect(fleetWithheld("fleet", undefined)).toBeUndefined();
    expect(fleetWithheld(undefined, { granted: [] })).toBeUndefined();
});

test("only a creation in the owner's own home goes on their list of pending pairings", () => {
    const owner = () => "ada@example.test";
    expect(homeCreator(homeConversationId(owner()), owner)).toBe(owner());
    expect(homeCreator(homeConversationId("vic@example.test"), owner)).toBeUndefined();
    expect(homeCreator(homeConversationId(owner()), () => undefined)).toBeUndefined();
    expect(homeCreator("regular-conversation", owner)).toBeUndefined();
    expect(homeCreator(undefined, owner)).toBeUndefined();
});
