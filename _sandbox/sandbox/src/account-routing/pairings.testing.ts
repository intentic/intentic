import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { openDocument } from "../store/open-document.js";
import { accountPairingsDocument, hashOf } from "./pairings-store.js";
import { routeSecretsDocument } from "./route-secrets.js";

// A pairing as an older build left it on both sides, for suites about what still admits it and what it becomes: nothing in
// the daemon makes one any more (2026-12-21). Not part of the build.

/** A pairing made at the target for the asking sandbox `from`, as `person`; answers its secret. */
export const plantPairing = async (historyRoot: string, { from, fromName, person }: { readonly from: string; readonly fromName: string; readonly person: string }): Promise<string> => {
    const secret = randomBytes(32).toString("base64url");
    const who = person.toLowerCase();
    await openDocument(accountPairingsDocument, join(historyRoot, accountPairingsDocument.path), { fallback: () => ({ pairings: [] }) }).update(({ pairings }) => ({
        pairings: [...pairings.filter((row) => row.from !== from || row.person !== who), { from, fromName, person: who, hash: hashOf(secret), createdAt: Date.now() }],
    }));
    return secret;
};

/** The pairing's secret as the asking sandbox holds it, for `target`, in the route secrets file at `path`. */
export const plantRouteSecret = async (path: string, target: string, person: string, secret: string): Promise<void> => {
    await openDocument(routeSecretsDocument, path, { fallback: () => ({ routes: [] }), atRestPurpose: routeSecretsDocument.path }).update(({ routes }) => ({
        routes: [...routes, { target, person: person.toLowerCase(), secret, createdAt: Date.now() }],
    }));
};
