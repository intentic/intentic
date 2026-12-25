import { fleetWithheld } from "./sandboxes.routes.js";

// The fleet CLI's routes answer for the turn that calls them, not for the sandbox: a turn whose role or people were
// not given the owner's account is refused, while a shell no planned turn owns keeps the card-per-create it always had.
test("a turn kept from the fleet card is refused by its name; one granted it, or no planned turn at all, goes on to the gate", () => {
    expect(fleetWithheld("fleet", { granted: ["github"] })).toContain('"fleet" card');
    expect(fleetWithheld("fleet", { granted: ["github", "fleet"] })).toBeUndefined();
    expect(fleetWithheld("fleet", undefined)).toBeUndefined();
    expect(fleetWithheld(undefined, { granted: [] })).toBeUndefined();
});
