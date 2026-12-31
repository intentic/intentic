import type { PageName } from "@intentic/sandbox-contract/app-routes";
import type { FrameKind } from "./links";
import { backIsHome, homeViewGuard, homeViewOf } from "./homeDetour";

// Home shows a sandbox's own view where its chat was, rather than sending the person into the sandbox for it: one rule
// at the router for every door pressed in Home's frame, and Back to the very chat the view was opened from.

const BOX = `a1b2c3d4e5f6`;
const HOME = { name: `home`, path: `/home/${BOX}`, params: { sandbox: BOX }, meta: { frame: `home` } } as const;
const BESIDE = { name: `inside:assistant`, path: `/s/${BOX}/assistant`, params: { sandbox: BOX }, meta: { frame: `inside`, page: `assistant` } } as const;

const at = (frame: FrameKind, name: PageName | undefined, params: Record<string, string>, query: Record<string, string> = {}, hash = ``) => ({
    meta: { frame, page: name },
    params: { sandbox: BOX, ...params },
    query,
    hash,
});
const models = at(`home`, `sandboxSettings`, { tab: `models` }, { open: `codex` }, `#keys`);

test(`a press on Home that leads to a sandbox's Models shows it on Home, carrying what the link asked of it`, () => {
    const shown = { query: { open: `codex`, show: `models` }, hash: `#keys` };
    expect(homeViewGuard(models, HOME)).toEqual({ path: `/home/${BOX}`, ...shown });
    // Home with no sandbox named yet is the sandbox open.
    expect(homeViewGuard(models, { ...HOME, path: `/home`, params: {} })).toEqual({ path: `/home`, ...shown });
    // Beside the sandbox's own rail, by a press there.
    expect(homeViewGuard(at(`inside`, `sandboxSettings`, { tab: `models` }, { open: `codex` }, `#keys`), BESIDE)).toEqual({ path: BESIDE.path, ...shown });
    expect(homeViewOf(shown.query)).toBe(`models`);
    expect(homeViewOf({ show: `secrets` })).toBeUndefined();
});

test.each<[string, Parameters<typeof homeViewGuard>[0], Parameters<typeof homeViewGuard>[1]]>([
    [`a press inside a sandbox`, models, { ...BESIDE, name: `inside:agents`, meta: { frame: `inside`, page: `agents` } }],
    [`a press beside its rail on All sandboxes`, models, BESIDE],
    [`a link into the sandbox`, { ...models, meta: { frame: `inside`, page: `sandboxSettings` } }, HOME],
    [`a view Home cannot show`, at(`home`, `sandboxSettings`, { tab: `agent` }), HOME],
    [`another sandbox's Models`, { ...models, params: { sandbox: `other`, tab: `models` } }, HOME],
    [`Home itself, a view's own query writes included`, at(`home`, undefined, {}, { show: `models` }), HOME],
])(`leaves %s to go where it says`, (_what, to, from) => {
    expect(homeViewGuard(to, from)).toBe(true);
});

// Opened by a reload or a link, there is nothing behind the view, or somewhere else, or another view of Home's.
test.each([
    [`/home`, true],
    [null, false],
    [`/s/box-1/agents`, false],
    [`/home?show=models`, false],
])(`with %s behind it, a step back reaches Home's chat: %s`, (back, home) => {
    expect(backIsHome({ back }, { path: `/home` })).toBe(home);
});
