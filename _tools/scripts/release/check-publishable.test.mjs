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
const requests = [];
const paths = [];

const server = createServer((request, response) => {
    const name = decodeURIComponent(request.url.slice(1));
    const document = request.headers.accept === ABBREVIATED ? "abbreviated" : "full";
    requests.push({ name, document });
    paths.push(request.url);
    response.writeHead(names[name]?.[document] ?? 404, { "content-type": "application/json" }).end("{}");
});
let registry = "";

before(async () => {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    registry = `http://127.0.0.1:${String(server.address().port)}`;
});
after(() => server.close());

test("a name the abbreviated document knows is known without asking for the full one", async () => {
    requests.length = 0;
    assert.equal(await known({ name: "@scope/published", registry }), true);
    assert.deepEqual(requests, [{ name: "@scope/published", document: "abbreviated" }]);
});

test("a 404 from the abbreviated document alone does not block: the full document is asked before the name is missing", async () => {
    requests.length = 0;
    assert.equal(await known({ name: "@scope/just-published", registry }), true);
    assert.deepEqual(requests, [
        { name: "@scope/just-published", document: "abbreviated" },
        { name: "@scope/just-published", document: "full" },
    ]);
});

test("a name both documents answer 404 for is missing", async () => {
    assert.equal(await known({ name: "@scope/never-published", registry }), false);
});

test("a registry that does not answer is not a missing name", async () => {
    assert.equal(await known({ name: "@scope/registry-down", registry }), true);
    // Nothing listening: a socket error, which the publish step reports in its own words.
    assert.equal(await known({ name: "@scope/published", registry: "http://127.0.0.1:9" }), true);
});

test("a scoped name's slash is escaped into one path segment, as the registry wants it", async () => {
    paths.length = 0;
    await known({ name: "@scope/published", registry: `${registry}/` });
    assert.deepEqual(paths, ["/@scope%2fpublished"]);
});
