import { nodeSettingsOf, type Route, routeOf } from "./policy.js";

/* WHICH WAY EACH RECORD BECOMES AN ENVELOPE: authored content on a person's yes whatever the settings; a reaction as the
   owner's `interactions` says, a yes by default; the catalog only by the node itself; anything else on a yes. */

test.each<{ key: string | undefined; byDefault: Route; whenAuto: Route }>([
    ...[
        `SocialMediaPosting/3mabc2222222a`,
        `Article/3mabc2222222a`,
        `BlogPosting/3mabc2222222a`,
        `Comment/3mabc2222222a`,
        `Person/self`,
        `Event/3mabc2222222a`,
        undefined,
    ].map((key) => ({ key, byDefault: `approve` as const, whenAuto: `approve` as const })),
    ...[`LikeAction`, `ShareAction`, `FollowAction`].map((type) => ({
        key: `${type}/${`a`.repeat(32)}`,
        byDefault: `approve` as const,
        whenAuto: `auto` as const,
    })),
    { key: `DataCatalog/self`, byDefault: `node-only`, whenAuto: `node-only` },
])(`$key goes by $byDefault, and by $whenAuto when reactions are let through`, ({ key, byDefault, whenAuto }) => {
    expect(routeOf(key, nodeSettingsOf({}))).toBe(byDefault);
    expect(routeOf(key, { interactions: `auto` })).toBe(whenAuto);
});

test(`settings the owner set wrong read as their defaults`, () => {
    expect(nodeSettingsOf({ interactions: `sometimes`, requirePasskey: `yes`, catalogKeywords: 3, roleShelter: `on` })).toMatchObject({ interactions: `approve`, requirePasskey: false, catalogKeywords: ``, catalogLanguages: ``, roleShelter: false, roleRegistry: false, roleGuide: false, guides: `` });
    expect(nodeSettingsOf({ interactions: `auto`, requirePasskey: true })).toMatchObject({ interactions: `auto`, requirePasskey: true });
});
