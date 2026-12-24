import { type ShareKeeper, shareHostApp } from "@intentic/api-contract/share-host";
import { clientIp } from "../client-ip.js";
import { serveBlob } from "./share-blob.js";
import type { ShareDeps } from "./share-context.js";
import { blobGate, googleSignIn, mailCode, report, unlock, verifyCode, viewerStatus } from "./share-viewer.js";

/* THE SHARE ORIGIN AS THIS PLATFORM KEEPS IT (SHARE_ORIGIN, a host of its own; @intentic/api-contract/share-host says what
 * answers on it): none of its routes answers on the api's own host (app.ts routes by Host). */

const keeperOf = (deps: ShareDeps): ShareKeeper => ({
    viewerDist: deps.viewerDist,
    viewerFile: async (path) => {
        const file = Bun.file(path);
        return (await file.exists()) ? { body: file, type: file.type } : undefined;
    },
    ipOf: (headers) => clientIp(headers, deps.config),
    status: (id) => viewerStatus(deps, id),
    unlock: (id, check, request) => unlock(deps, id, check, request),
    blob: async (id, blobId, request) => {
        const gate = await blobGate(deps, id, request.pass);
        return `ok` in gate ? serveBlob(deps, gate.ok, blobId, request) : gate;
    },
    people: {
        mailCode: (id, email) => mailCode(deps, id, email),
        verifyCode: (id, email, code, request) => verifyCode(deps, id, email, code, request),
        googleSignIn: (id, credential, request) => googleSignIn(deps, id, credential, request),
        report: (id, body, request) => report(deps, id, body, request),
    },
});

export const platformShareHost = (deps: ShareDeps) => shareHostApp(keeperOf(deps));
