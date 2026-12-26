import { homePath, insidePath, localPath, page } from "@intentic/sandbox-contract/app-routes";
import { type LocalFace, wearFace } from "../../app/environments/local";
import { HOME_PATH, localFirstScreen, rootLanding, sandboxEntry } from "./firstScreens";

// Home is the first screen; a sandbox's own first screen is its board, inside it. A guest keeps the one way in it has.

const MEMBER = { isGuest: false, homeOnly: false };
const GUEST = { isGuest: true, homeOnly: false };
const HOME_ONLY = { isGuest: true, homeOnly: true };
const BOX = `a1b2c3d4e5f6`;

// The master view for the person, the board of the sandbox open last on a phone; a guest gets the one screen it has.
test.each([
    [`a member`, MEMBER, false, HOME_PATH],
    [`a member on a phone`, MEMBER, true, insidePath(BOX, page.agents())],
    [`a guest`, GUEST, false, insidePath(BOX, page.chat())],
    [`a guest on a phone`, GUEST, true, insidePath(BOX, page.chat())],
    [`a home-only guest`, HOME_ONLY, false, HOME_PATH],
    [`a home-only guest on a phone`, HOME_ONLY, true, homePath(BOX)],
])(`the bare address opens for %s`, (_who, tier, phone, landing) => {
    expect(rootLanding(tier, phone, BOX)).toBe(landing);
    expect(rootLanding(tier, phone, undefined)).toBe(HOME_PATH);
});

// A folder or a document opened in a window of its own lands on what was opened, This computer's on its agents.
test(`a local window's first screen is read off the face it wears`, () => {
    const face: LocalFace = { daemonUrl: `http://127.0.0.1:47201`, token: `t`.repeat(64), id: `f1`, name: `local`, path: `/home/ada/intentic/local` };
    try {
        wearFace({ ...face, home: true });
        expect(localFirstScreen()).toBe(localPath(`agents`));
        wearFace(face);
        expect(localFirstScreen()).toBe(localPath(`files`));
    } finally {
        delete window.__INTENTIC_LOCAL__;
    }
});

test(`opening a sandbox returns to the screen it was left on, and to its board when it was left on none`, () => {
    const file = insidePath(BOX, page.workspace(`src/app.ts`));
    expect(sandboxEntry(BOX, file, MEMBER)).toBe(file);
    const changes = insidePath(BOX, page.agent(`a1`, { query: { view: `changes` } }));
    expect(sandboxEntry(BOX, changes, MEMBER)).toBe(changes);
    expect(sandboxEntry(BOX, undefined, MEMBER)).toBe(insidePath(BOX, page.agents()));
});

test(`a screen kept before frames is read as that sandbox's`, () => {
    expect(sandboxEntry(BOX, `/workspace/src/app.ts`, MEMBER)).toBe(insidePath(BOX, page.workspace(`src/app.ts`)));
    expect(sandboxEntry(BOX, `/sandbox/models?provider=claude`, MEMBER)).toBe(
        insidePath(BOX, page.sandboxSettings(`models`, { query: { provider: `claude` } })),
    );
});

test.each([
    `/`,
    `/home`,
    `/home/box-1`,
    `/home/account/appearance`,
    `/settings/appearance`,
    `/deleted-sandboxes`,
    `/s/${BOX}/account`,
    `/s/other/workspace`,
    `/s/${BOX}`,
    `/s/${BOX}/menu`,
    `/menu`,
])(`%s is no screen of the sandbox, so opening it lands on its board`, (remembered) => {
    expect(sandboxEntry(BOX, remembered, MEMBER)).toBe(insidePath(BOX, page.agents()));
});
