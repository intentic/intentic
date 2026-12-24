import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { lensRefuses, lensRoleId, type RoleAccess, reachOf, reachTip } from "./roleReach";

const card = { id: `test` };
// The card held to a profile fenced to these folders (one area each), with these tools.
const fenced = (folders: readonly string[], tools?: AccessProfile[`tools`], roles = [card.id]): RoleAccess => ({
    profiles: [{ roles, areas: folders.map((_, at) => `area-${at}`), ...(tools === undefined ? {} : { tools }) }],
    areas: folders.map((folder, at) => ({ id: `area-${at}`, folders: [folder] })),
});

it.each<[string, RoleAccess, string[], string[]]>([
    [`no profile`, { profiles: [], areas: [] }, [`anything/at/all`], []],
    [`a profile listing another card`, fenced([`docs`], undefined, [`someone-else`]), [`apps`], []],
    // The road to a reachable folder stays lit, or the reader cannot get there.
    [`a fence`, fenced([`intentic/_editor`]), [`intentic`, `intentic/_editor`, `intentic/_editor/web/a.ts`], [`intentic/_sandbox`, `apps`]],
    // A sibling that merely starts with the same letters is not inside: the bug a string prefix would ship.
    [`a same-prefix sibling`, fenced([`apps/web`]), [`apps/web`], [`apps/web2`, `apps/web2/src`]],
    // A card that cannot read reaches nothing, however generous its folders.
    [`no file access`, fenced([`docs`], { files: `none` }), [], [`docs`]],
])(`reads what a card reaches under %s`, (_, access, reached, refused) => {
    const { refuses } = reachOf(card, access);
    expect([reached.filter(refuses), refused.filter((path) => !refuses(path))]).toEqual([[], []]);
});

it(`says on the card which folders it is held to, and warns when it reaches none`, () => {
    expect(reachTip(`Docs bot`, reachOf(card, fenced([`docs`, `apps/web`]))).rows).toContainEqual({ label: `Folders`, value: `docs, apps/web` });
    expect(reachTip(`Docs bot`, reachOf(card, fenced([`docs`], { files: `none` }))).tone).toBe(`warning`);
});

it(`dims through the lens only while a role is read as`, () => {
    const refused = (): boolean[] => [`README.md`, `src/main.ts`].map((path) => lensRefuses([card], path, fenced([`src`])));
    expect(refused()).toEqual([false, false]);
    lensRoleId.value = card.id;
    expect(refused()).toEqual([true, false]);
    lensRoleId.value = undefined;
});
