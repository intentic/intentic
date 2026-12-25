import { parseControlLine } from "../control.js";

const TOKEN = `a`.repeat(64);

describe(`parseControlLine`, () => {
    // An origin is a scheme and a host: anything more (a path, a wildcard) would widen what the handoff opens.
    it(`refuses a handoff to something that is not an exact origin`, () => {
        const grant = (origins: readonly string[]) => JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: `/x`, kind: `file`, origins });
        for (const origins of [[`https://app.intentic.dev/`], [`*`], [`file:///etc`], []]) {
            expect(parseControlLine(grant(origins))).toHaveProperty(`invalid`);
        }
        expect(parseControlLine(grant([`https://app.intentic.dev`]))).toMatchObject({ origins: [`https://app.intentic.dev`] });
    });

    it(`refuses a pairing at an address that is not the web's, or with no token`, () => {
        const paired = { url: `https://s1.example.dev`, token: `ixb1_a`, name: `Work` };
        expect(parseControlLine(JSON.stringify({ op: `browser-pair`, ...paired, url: `file:///etc` }))).toHaveProperty(`invalid`);
        expect(parseControlLine(JSON.stringify({ op: `browser-sandboxes`, sandboxes: [{ ...paired, token: `` }] }))).toHaveProperty(`invalid`);
    });

    // A short token is one a page could guess; the app mints 64 hex characters (local.rs `token`).
    it(`refuses a token too short to be secret, and anything it does not know`, () => {
        expect(parseControlLine(JSON.stringify({ op: `revoke`, token: `short` }))).toHaveProperty(`invalid`);
        expect(parseControlLine(JSON.stringify({ op: `grant`, token: TOKEN, id: `w1`, path: `/x`, kind: `device` }))).toHaveProperty(`invalid`);
        expect(parseControlLine(JSON.stringify({ op: `serve-everything` }))).toHaveProperty(`invalid`);
        expect(parseControlLine(`not json`)).toEqual({ invalid: `not JSON: not json` });
    });
});
