import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { ownsWayBack } from "./phoneScreens";

const BOX = `a1b2c3d4e5f6`;

// The board, and every conversation and its pages under it, in either form of address: anywhere else on a phone, the
// shell's back arrow is the only way out.
it.each([
    [insidePath(BOX, page.agents()), true],
    [insidePath(BOX, page.agent(`cnv_1`)), true],
    [insidePath(BOX, page.agentPage(`cnv_1`, `p1`)), true],
    [`/agents/cnv_1`, true],
    [insidePath(BOX, page.menu()), false],
    [insidePath(BOX, page.workspace()), false],
    [`/agentsmith`, false],
])(`%s draws its own way back: %s`, (path, owns) => {
    expect(ownsWayBack(path)).toBe(owns);
});
