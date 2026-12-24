import { arrivalMode, definitionSeedFor } from "./profiles.js";

it(`takes the mode a caller names, reads an older desktop app's desk profile as hands-off, and anything else as no answer`, () => {
    expect(arrivalMode({ mode: `hands-on`, profile: `desk` })).toBe(`hands-on`);
    expect(arrivalMode({ profile: `desk` })).toBe(`hands-off`);
    expect(arrivalMode({ profile: `default` })).toBeUndefined();
});

it(`seeds a hands-off sandbox with its mode as base64 TOML, and any other with nothing`, () => {
    expect(Buffer.from(definitionSeedFor(`hands-off`) ?? ``, `base64`).toString(`utf8`)).toMatch(/^\[settings\]\nmode = "hands-off"$/mu);
    expect(definitionSeedFor(`hands-on`)).toBeUndefined();
    expect(definitionSeedFor(undefined)).toBeUndefined();
});
