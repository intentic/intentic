import { fenceHoldsRole } from "../role-home.js";

// Who may wear a card, by the folder it opens in: the rule the Access tab draws and the daemon refuses on.
const at = (startIn: string) => ({ workspace: { startIn } });

test.each<[readonly string[] | undefined, Parameters<typeof fenceHoldsRole>[1], boolean]>([
    [undefined, at("support/inbox"), true],
    [undefined, {}, true],
    [["support"], at("support/inbox"), true],
    [["support"], at("finance"), false],
    [["support"], at("support2"), false],
    // Homed at the root, which holds everything: the owner's alone, however the card says it.
    [["support"], {}, false],
    [["support"], { workspace: {} }, false],
    [["support"], at(""), false],
    [[], {}, false],
])("a holder fenced to %j wears a card at %j: %p", (fence, role, holds) => {
    expect(fenceHoldsRole(fence, role)).toBe(holds);
});
