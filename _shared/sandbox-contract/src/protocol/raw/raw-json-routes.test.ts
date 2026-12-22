import { RAW_JSON_ROUTES, type RawJsonRoute } from "./raw-json-routes.js";
import { RAW_ROUTES, rawRouteUrl } from "./raw-routes.js";

// The daemon's hand-written routes that answer plain JSON, by key: each entry is a route the daemon registers, says what it
// takes and answers, and parses what the editor reads off the wire.

const entries = Object.entries<RawJsonRoute>(RAW_JSON_ROUTES);
const keys = entries.map(([key]) => key);
const bodies = (route: RawJsonRoute): number => [route.input !== undefined, route.text === true, route.bytes === true].filter(Boolean).length;

describe(`RAW_JSON_ROUTES`, () => {
    it(`names only routes the daemon registers, so a typed call can never aim at a path nothing serves`, () => {
        expect(keys.filter((key) => !(key in RAW_ROUTES))).toEqual([]);
    });

    it(`gives a route one kind of body: JSON, a document, or bytes`, () => {
        expect(entries.filter(([, route]) => bodies(route) > 1).map(([key]) => key)).toEqual([]);
    });

    it(`takes a body only on a route that writes: a read has none to send`, () => {
        expect(entries.filter(([key, route]) => key.startsWith(`GET `) && bodies(route) > 0).map(([key]) => key)).toEqual([]);
    });

    it(`has a path every {param} of which is filled and encoded as one segment`, () => {
        expect(rawRouteUrl(`GET /fleet/{handle}/bundle`, { handle: `my laptop/1` })).toBe(`/fleet/my%20laptop%2F1/bundle`);
        expect(rawRouteUrl(`GET /s2s/messages/{id}/files/{name}`, { id: `m 1`, name: `plan.md` })).toBe(`/s2s/messages/m%201/files/plan.md`);
    });
});

describe(`what the sign-in's doors answer`, () => {
    it(`accepts the WebAuthn options only with the challenge the browser's own parser needs, and passes the rest on`, () => {
        const options = RAW_JSON_ROUTES[`POST /system/passkeys/assert/options`].output;
        expect(options.parse({ challenge: `AQID`, rpId: `app.test` })).toMatchObject({ challenge: `AQID`, rpId: `app.test` });
        expect(options.safeParse({ rpId: `app.test` }).success).toBe(false);
    });

    it(`reads a session recovery as the session and the codes still unspent`, () => {
        expect(RAW_JSON_ROUTES[`POST /system/session/recover`].output.parse({ token: `s`, expiresAt: 5, email: `a@example.com`, remaining: 3 })).toEqual({
            token: `s`,
            expiresAt: 5,
            email: `a@example.com`,
            remaining: 3,
        });
    });
});
