import { diagnose, retries } from "./diagnosis.js";

describe(`why a source can't be read`, () => {
    test.each([
        [`Source returned HTTP 404`, `gone`],
        [`Source returned HTTP 410`, `gone`],
        [`Source returned HTTP 403`, `refused`],
        [`Source returned HTTP 401`, `refused`],
        [`Source returned HTTP 429`, `busy`],
        [`Source returned HTTP 503`, `down`],
        [`Relay connection failed; Relay read timed out or stopped`, `relays`],
        [`Response exceeds size limit`, `tooBig`],
        [`the CAR is larger than 4096 KB`, `tooBig`],
        [`old-blog.example resolves to an address that is not public`, `address`],
        [`http: addresses are not read; only https`, `address`],
        [`Expected a Bluesky handle or DID`, `address`],
        [`fetch failed`, `unreachable`],
        [`getaddrinfo ENOTFOUND old-blog.example`, `unreachable`],
        [`Too many redirects`, `unreachable`],
        [`DAG-CBOR ends early`, `unknown`],
    ] as const)(`%s reads as %s`, (error, reason) => {
        expect(diagnose(error)).toBe(reason);
    });

    test(`only what the site or the network caused clears by waiting`, () => {
        expect(retries(`down`)).toBe(true);
        expect(retries(`relays`)).toBe(true);
        expect(retries(`gone`)).toBe(false);
        expect(retries(`address`)).toBe(false);
    });
});
