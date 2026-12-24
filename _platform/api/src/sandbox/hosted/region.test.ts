import { hostedRegionFor } from "./region.js";

// A European caller's machine stays in the EEA region, the UK and Switzerland included; an unknown country (no Cloudflare in
// front, or its own "cannot place it") is not guessed to be Europe.
it.each([
    [`PL`, `arn`],
    [` gb `, `arn`],
    [`CH`, `arn`],
    [`US`, `iad`],
    [`XX`, `iad`],
    [undefined, `iad`],
])(`places a caller from %s in %s`, (country, region) => {
    expect(hostedRegionFor({ region: `iad`, regionEu: `arn` }, new Headers(country === undefined ? {} : { "cf-ipcountry": country }))).toBe(region);
});
