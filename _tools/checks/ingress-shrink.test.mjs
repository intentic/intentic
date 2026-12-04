// Pins what ingress-shrink refuses of a released ingress table: a route gone, or moved to another method, path or request
// encoding; and what it leaves alone: a route added, another answer or proof on the same route, a reflowed entry, a key
// renamed over the same route, and a move excused with allow(ingress-shrink).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ingressRoutes, ingressShrinks } from "./lib/ingress-routes.mjs";

const table = (entries) => `import type { z } from "zod";\n\nexport const PLATFORM_INGRESS = {\n${entries.join("\n")}\n} as const;\n`;
const CLAIM = `    setupClaim: { method: "POST", path: "/setup/claim", auth: "code", body: "form", answer: "text", input: SetupClaimFormSchema },`;
const FAREWELL = [
    `    // The container is gone.`,
    `    farewell: {`,
    `        method: "POST",`,
    `        path: "/sandbox/farewell",`,
    `        auth: "connect",`,
    `        body: "json",`,
    `        answer: "json",`,
    `    },`,
];
const shrinks = (base, head) => {
    const headText = table(head);
    return ingressShrinks(ingressRoutes(table(base)), ingressRoutes(headText), headText.split("\n")).map(
        ({ name, now }) => `${name} ${now ?? "gone"}`,
    );
};

test("each route is read with its method, path and request encoding, one line or many", () => {
    const routes = ingressRoutes(table([CLAIM, ...FAREWELL]));
    assert.deepEqual(
        [...routes].map(([name, { method, path, body }]) => `${name} ${method} ${path} ${body}`),
        ["setupClaim POST /setup/claim form", "farewell POST /sandbox/farewell json"],
    );
    assert.equal(ingressRoutes("export const OTHER = {};"), undefined);
});

test("a released route gone, or at another method, path or encoding, is a finding", () => {
    assert.deepEqual(shrinks([CLAIM, ...FAREWELL], [CLAIM]), ["farewell gone"]);
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`"/setup/claim"`, `"/setup/redeem"`)]), ["setupClaim POST /setup/redeem (form body)"]);
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`body: "form"`, `body: "json"`)]), ["setupClaim POST /setup/claim (json body)"]);
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`method: "POST"`, `method: "GET"`)]), ["setupClaim GET /setup/claim (form body)"]);
});

test("an added route, another answer or proof, a reflowed entry, or an excused move is no finding", () => {
    assert.deepEqual(shrinks([CLAIM], [CLAIM, ...FAREWELL]), []);
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`answer: "text"`, `answer: "json"`).replace(`auth: "code"`, `auth: "none"`)]), []);
    assert.deepEqual(
        shrinks(FAREWELL, [`    farewell: { method: "POST", path: "/sandbox/farewell", auth: "connect", body: "json", answer: "json" },`]),
        [],
    );
    const moved = [
        `    // allow(ingress-shrink): no release ever called the old path; it shipped dark`,
        CLAIM.replace(`"/setup/claim"`, `"/setup/redeem"`),
    ];
    assert.deepEqual(shrinks([CLAIM], moved), []);
});

test("a route renamed in the table but still served at the same method, path and encoding is no finding", () => {
    // The key is the code's name for the route; a machine calls the method and path.
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`setupClaim:`, `setupRedeem:`)]), []);
    // Renamed and moved is still a route gone.
    assert.deepEqual(shrinks([CLAIM], [CLAIM.replace(`setupClaim:`, `setupRedeem:`).replace(`"/setup/claim"`, `"/setup/redeem"`)]), ["setupClaim gone"]);
});
