import { floatingPath, homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { guestAllowedPath, guestFenceOf, homeOnlyAllowedPath, inSandboxSettings } from "./guestPaths";

// The pages a guest may stand on, and the ones the shell sends it home from, so a new page lands on the refused side by
// default. A home-only guest stands in the master view and on the sessions its home started, never on a chat of its own
// or a board. Judged by the page an address names and its frame, in either form an address comes in.

const BOX = `a1b2c3d4e5f6`;
const inside = (link: Parameters<typeof insidePath>[1]) => insidePath(BOX, link);

const EITHER = [
    inside(page.phones()),
    homePath(BOX, page.phones(`pixel`)),
    inside(page.agent(`abc`)),
    inside(page.agentPage(`abc`, `p1`)),
    inside(page.account(`appearance`)),
    homePath(undefined, page.account()),
    inside(page.sandboxSettings(`access`, { query: { section: `people` } })),
    `/login`,
    `/invite/tok_1`,
    // The same pages at their addresses from before frames.
    `/phones/pixel`,
    `/agents/abc`,
    `/settings/appearance`,
    `/sandbox/access`,
];
const GUEST = [inside(page.chat()), inside(page.agents()), floatingPath(BOX, `chat`), `/chat`, `/agents`, `/floating/chat`];
const HOME_ONLY = [homePath(), homePath(BOX), homePath(BOX, page.agent(`abc`))];
const NEITHER = [
    `/`,
    inside(page.workspace(`src/app.ts`)),
    inside(page.capabilities()),
    inside(page.browsers()),
    inside(page.terminal()),
    inside(page.sandboxSettings()),
    inside(page.sandboxSettings(`secrets`)),
    inside(page.extension(`pipelines`)),
    floatingPath(BOX, `terminal`),
    homePath(BOX, page.chat()),
    homePath(BOX, page.agents()),
    `/workspace`,
    `/desktop`,
    `/sandbox`,
    `/sandbox/accessories`,
    `/ext/pipelines`,
    `/homework`,
];

it.each([
    ...EITHER.map((path) => [path, true, true] as const),
    ...GUEST.map((path) => [path, true, false] as const),
    ...HOME_ONLY.map((path) => [path, false, true] as const),
    ...NEITHER.map((path) => [path, false, false] as const),
])(`%s admits a guest: %s, a home-only guest: %s`, (path, guest, homeOnly) => {
    expect([guestAllowedPath(path), homeOnlyAllowedPath(path)]).toEqual([guest, homeOnly]);
});

// A guest's own section stands in for the rest of the sandbox's settings, so none of them sends it to its chat.
it(`tells the sandbox's settings from the other pages a guest is refused`, () => {
    expect([inside(page.sandboxSettings()), inside(page.sandboxSettings(`ports`)), homePath(BOX, page.sandboxSettings()), `/sandbox/models`].filter(inSandboxSettings)).toHaveLength(4);
    expect([inside(page.capabilities()), inside(page.account()), homePath(BOX), `/`].filter(inSandboxSettings)).toEqual([]);
});

it(`sends a guest to a screen its own fence admits`, () => {
    for (const fence of [guestFenceOf(true, BOX), guestFenceOf(false, BOX)]) {
        expect(fence.allowed(fence.home)).toBe(true);
    }
    expect(guestFenceOf(false).home).toBe(homePath());
});
