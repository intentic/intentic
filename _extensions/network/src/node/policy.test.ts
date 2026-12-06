import { kindOf, nodeSettingsOf, routeOf } from "./policy.js";

/* WHICH WAY EACH RECORD BECOMES AN ENVELOPE: authored content on a person's yes whatever the settings; a reaction as the
   owner's `interactions` says, a yes by default; the catalog only by the node itself; anything else on a yes. */

const LIKE = `LikeAction/${`a`.repeat(32)}`;

test(`authored content always waits for a yes`, () => {
    for (const key of [`SocialMediaPosting/3mabc2222222a`, `Article/3mabc2222222a`, `BlogPosting/3mabc2222222a`, `Comment/3mabc2222222a`, `Person/self`]) {
        expect(kindOf(key)).toBe(`authored`);
        expect(routeOf(key, { interactions: `auto` })).toBe(`approve`);
    }
});

test(`reactions and their undoing follow the interactions setting, a yes by default`, () => {
    for (const key of [LIKE, `ShareAction/${`b`.repeat(32)}`, `FollowAction/${`c`.repeat(32)}`]) {
        expect(kindOf(key)).toBe(`interaction`);
        expect(routeOf(key, nodeSettingsOf({}))).toBe(`approve`);
        expect(routeOf(key, { interactions: `auto` })).toBe(`auto`);
    }
});

test(`the catalog is the node's own, and an unknown type or a one-off waits for a yes`, () => {
    expect(routeOf(undefined, { interactions: `auto` })).toBe(`approve`);
    expect(routeOf(`DataCatalog/self`, { interactions: `auto` })).toBe(`node-only`);
    expect(routeOf(`Event/3mabc2222222a`, { interactions: `auto` })).toBe(`approve`);
});

test(`settings the owner set wrong read as their defaults`, () => {
    expect(nodeSettingsOf({ interactions: `sometimes`, requirePasskey: `yes`, catalogKeywords: 3, roleShelter: `on` })).toMatchObject({ interactions: `approve`, requirePasskey: false, catalogKeywords: ``, catalogLanguages: ``, roleShelter: false, roleRegistry: false, roleGuide: false, guides: `` });
    expect(nodeSettingsOf({ interactions: `auto`, requirePasskey: true })).toMatchObject({ interactions: `auto`, requirePasskey: true });
});
