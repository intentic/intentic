import { RAW_JSON_ROUTES, type RawJsonRoute } from "./raw-json-routes.js";
import { rawRouteUrl } from "./raw-routes.js";

test(`a hand-written route takes one kind of body, and a read takes none`, () => {
    const bodies = (route: RawJsonRoute): number => [route.input !== undefined, route.text === true, route.bytes === true].filter(Boolean).length;
    const wrong = Object.entries<RawJsonRoute>(RAW_JSON_ROUTES).filter(([key, route]) => bodies(route) > (key.startsWith(`GET `) ? 0 : 1));
    expect(wrong.map(([key]) => key)).toEqual([]);
});

test(`every {param} of a path is filled and encoded as one segment`, () => {
    expect(rawRouteUrl(`GET /fleet/{handle}/bundle`, { handle: `my laptop/1` })).toBe(`/fleet/my%20laptop%2F1/bundle`);
    expect(rawRouteUrl(`GET /s2s/messages/{id}/files/{name}`, { id: `m 1`, name: `plan.md` })).toBe(`/s2s/messages/m%201/files/plan.md`);
});

test(`the WebAuthn options are accepted only with the challenge the browser's own parser needs, and the rest is passed on`, () => {
    const options = RAW_JSON_ROUTES[`POST /system/passkeys/assert/options`].output;
    expect(options.parse({ challenge: `AQID`, rpId: `app.test` })).toMatchObject({ challenge: `AQID`, rpId: `app.test` });
    expect(options.safeParse({ rpId: `app.test` }).success).toBe(false);
});
