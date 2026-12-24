// Pins which registry answers check-publishable.mjs reads as "npm has never seen this name", against a local server
// playing the registry: only a 404 from both the abbreviated and the full document blocks a release.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { known } from "./check-publishable.mjs";

const ABBREVIATED = "application/vnd.npm.install-v1+json";

// Each name's status for the abbreviated document and the full one, and every request the server saw.
const names = {
    "@scope/published": { abbreviated: 200, full: 200 },
    // A first publish the full document already shows and the install endpoint does not yet.
    "@scope/just-published": { abbreviated: 404, full: 200 },
    "@scope/never-published": { abbreviated: 404, full: 404 },
    "@scope/registry-down": { abbreviated: 503, full: 503 },
};
const paths = [];

const server = createServer((request, response) => {
    const name = decodeURIComponent(request.url.slice(1));
    const document = request.headers.accept === ABBREVIATED ? "abbreviated" : "full";
    paths.push(request.url);
    response.writeHead(names[name]?.[document] ?? 404, { "content-type": "application/json" }).end("{}");
});
let registry = "";

before(async () => {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    registry = `http://127.0.0.1:${String(server.address().port)}`;
});
after(() => server.close());

test("only a name both documents answer 404 for is missing, and a registry that does not answer is no missing name", async () => {
    for (const [name, isKnown] of [["published", true], ["just-published", true], ["never-published", false], ["registry-down", true]]) {
        assert.equal(await known({ name: `@scope/${name}`, registry }), isKnown, name);
    }
    // Nothing listening: a socket error, which the publish step reports in its own words.
    assert.equal(await known({ name: "@scope/published", registry: "http://127.0.0.1:9" }), true);
    // The slash is escaped into one path segment, as the registry wants it.
    assert.equal(paths[0], "/@scope%2fpublished");
});
