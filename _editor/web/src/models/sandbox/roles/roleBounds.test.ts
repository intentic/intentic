import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { profilesHolding } from "./roleBounds";

test(`a card is held by the profiles listing it and no others`, () => {
    const profiles: AccessProfile[] = [
        { id: `a`, roles: [`reviewer`] },
        { id: `b`, roles: [`writer`] },
        { id: `c` },
    ];
    expect(profilesHolding(profiles, `reviewer`).map((profile) => profile.id)).toEqual([`a`]);
    expect(profilesHolding(profiles, `nobody`)).toEqual([]);
});
