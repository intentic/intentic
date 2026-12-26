import { homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { isAccountPath, isAccountRoute, isHomePath } from "./home";

// Home's own page, and the account's pages, which need no sandbox: read off the address in either form it comes in.

const BOX = `a1b2c3d4e5f6`;

test.each([
    // address, Home's own page, the account's
    [homePath(), true, true],
    [homePath(BOX), true, true],
    [`${homePath()}?add=sandbox`, true, true],
    [homePath(undefined, page.account(`appearance`, { query: { plan: `welcome` } })), false, true],
    [insidePath(BOX, page.account(`notifications`, { hash: `voice` })), false, true],
    [insidePath(BOX, page.deletedSandboxes()), false, true],
    // The same pages at their addresses from before frames.
    [`/settings/appearance`, false, true],
    [`/deleted-sandboxes#deleted`, false, true],
    [homePath(BOX, page.workspace()), false, false],
    [homePath(BOX, page.sandboxSettings()), false, false],
    [insidePath(BOX), false, false],
    [`/homework`, false, false],
    [`/settingsx`, false, false],
    [`/deleted-sandboxes/other`, false, false],
    [`/sandbox/agent`, false, false],
])(`%s is Home's own page: %s, and needs no sandbox: %s`, (path, home, account) => {
    expect([isHomePath(path), isAccountPath(path)]).toEqual([home, account]);
});

test(`a route is the account's on Home's own page and on an account page in either frame`, () => {
    expect(isAccountRoute({ meta: { frame: `home` }, params: {} })).toBe(true);
    expect(isAccountRoute({ meta: { frame: `inside`, page: `account` }, params: { sandbox: BOX } })).toBe(true);
    expect(isAccountRoute({ meta: { frame: `home`, page: `workspace` }, params: { sandbox: BOX } })).toBe(false);
    expect(isAccountRoute({ meta: {}, params: {} })).toBe(false);
});
