import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { boardViewOf, boardViewRoute } from "./deviceLinks";

test("the board's placement face is in the URL, and its computers' face is the bare address every older link names", () => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
    expect(boardViewRoute(`placement`)).toEqual({ path: insidePath(`a1b2c3d4e5f6`, page.devices()), query: { view: `placement` } });
    expect(boardViewRoute(`computers`)).toEqual({ path: insidePath(`a1b2c3d4e5f6`, page.devices()), query: {} });
    expect([boardViewOf(`placement`), boardViewOf(`computers`), boardViewOf(`grid`), boardViewOf(undefined), boardViewOf([`placement`])]).toEqual([
        `placement`,
        `computers`,
        undefined,
        undefined,
        undefined,
    ]);
});
