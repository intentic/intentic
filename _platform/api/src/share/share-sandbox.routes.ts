import type { IngressRouteName } from "@intentic/api-contract/ingress";
import { shareStateAt } from "@intentic/api-contract/share-host";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type IngressKit, ingressServer } from "../ingress.js";
import type { ShareDeps } from "./share-context.js";
import { shareLimitsOf, shareOriginOf } from "./share-rules.js";
import {
    accountBytes,
    type Caller,
    changeSettings,
    closedRefusalOf,
    commitShare,
    createShare,
    listShares,
    type Outcome,
    removeShare,
    uploadBlob,
} from "./share-sandbox.js";

/* THE SHARING SANDBOX'S ROUTES (PLATFORM_INGRESS's share*), under its
 * connect token exactly as announce is. A sandbox creates a share under an id it minted, uploads its blobs one by one,
 * commits a version, changes what needs no new key, takes it down and reads its counts (share-sandbox.ts). Every route
 * touches only the calling sandbox's own shares: one of another sandbox's answers 404 as one that does not exist. A
 * platform with no SHARE_ORIGIN answers 503 to all of them. */

// An app of its own (share-mount.ts), handed each request whole: nothing of the api's context reaches it.
type ShareRoutesEnv = { Variables: Record<string, never> };

// The blob upload's path, which carries ciphertext past the api's 1 MiB body limit (app.ts) and is counted here instead.
const SHARE_BLOB_UPLOAD = /^\/sandbox\/shares\/[^/]+\/blobs\/[^/]+$/u;

const ID = /^[A-Za-z0-9_-]{1,64}$/u;
// Every body but a blob's: a commit naming every blob of a version is the largest.
const JSON_BODY_LIMIT = 1024 * 1024;

type Ingress = ReturnType<typeof ingressServer<ShareRoutesEnv>>;

// The doors every route goes through: who calls, and the caller's own share.
const doorsOf = (deps: ShareDeps) => {
    const { prisma, config } = deps;
    // Who calls, or the refusal: no shares here (503), no token, or a token no sandbox holds (404, as announce answers).
    const callerOf = async <K extends IngressRouteName>(kit: IngressKit<K>): Promise<Caller | Response> => {
        if (shareOriginOf(config) === undefined) {
            return kit.refuse(503, `this platform keeps no shared links`);
        }
        if (kit.connectToken === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const sandbox = await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(kit.connectToken) }, select: { id: true, ownerId: true } });
        return sandbox ?? kit.refuse(404, `unknown sandbox`);
    };
    // The caller's own share by id, or the 404 one that does not exist and one of another sandbox's both get.
    const ownShareOf = async <K extends IngressRouteName>(kit: IngressKit<K>, id: string | undefined) => {
        const caller = await callerOf(kit);
        if (caller instanceof Response) {
            return caller;
        }
        const share = id !== undefined && ID.test(id) ? await prisma.share.findUnique({ where: { id } }) : null;
        return share !== null && share.sandboxId === caller.id ? { caller, share } : kit.refuse(404, `unknown share`);
    };
    return { callerOf, ownShareOf };
};
type Doors = ReturnType<typeof doorsOf>;

const answered = <K extends IngressRouteName, T>(kit: IngressKit<K>, outcome: Outcome<T>, ok: (value: T) => Response): Response =>
    `ok` in outcome ? ok(outcome.ok) : kit.refuse(outcome.status, outcome.error);

// Making a share and its content: create, a blob, a commit.
const contentRoutes = (ingress: Ingress, deps: ShareDeps, { callerOf, ownShareOf }: Doors): void => {
    const { config } = deps;
    ingress(`shareCreate`, async (_c, kit) => {
        const caller = await callerOf(kit);
        if (caller instanceof Response) {
            return caller;
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `a share is an id, its access, its expiry and its notify label`);
        }
        return answered(kit, await createShare(deps, caller, body), () => kit.answer({ id: body.id, origin: shareOriginOf(config) ?? `` }));
    });

    ingress(`shareBlob`, async (c, kit) => {
        const found = await ownShareOf(kit, c.req.param(`id`));
        if (found instanceof Response) {
            return found;
        }
        const closed = await closedRefusalOf(deps, found.share);
        if (closed !== undefined) {
            return kit.refuse(closed.status, closed.error);
        }
        const blobId = c.req.param(`blobId`) ?? ``;
        const length = Number(c.req.header(`content-length`) ?? Number.NaN);
        const declared = Number.isFinite(length) ? length : undefined;
        if (declared !== undefined && declared > shareLimitsOf(config).blobMaxBytes) {
            return kit.refuse(413, `a blob may hold ${shareLimitsOf(config).blobMaxBytes} bytes`);
        }
        const upload = { blobId: ID.test(blobId) ? blobId : ``, declared, body: c.req.raw.body ?? new Blob([]).stream() };
        return answered(kit, await uploadBlob(deps, found.caller, found.share, upload), () => kit.answer({ ok: true }));
    });

    ingress(`shareCommit`, async (c, kit) => {
        const found = await ownShareOf(kit, c.req.param(`id`));
        if (found instanceof Response) {
            return found;
        }
        const closed = await closedRefusalOf(deps, found.share);
        if (closed !== undefined) {
            return kit.refuse(closed.status, closed.error);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `a commit names its version, its manifest and its blobs`);
        }
        return answered(kit, await commitShare(deps, found.share, body), (status) => kit.answer(status));
    });
};

// Keeping a share: its settings, its removal, the list.
const keepingRoutes = (ingress: Ingress, deps: ShareDeps, { callerOf, ownShareOf }: Doors): void => {
    ingress(`shareSettings`, async (c, kit) => {
        const found = await ownShareOf(kit, c.req.param(`id`));
        if (found instanceof Response) {
            return found;
        }
        // A held share's settings still change; an ended one's do not.
        const state = shareStateAt(found.share, deps.now());
        if (state === `expired` || state === `removed`) {
            const closed = await closedRefusalOf(deps, found.share);
            return kit.refuse(closed?.status ?? 410, closed?.error ?? `this share has ended`);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `settings are access, expiresAt and notifyLabel`);
        }
        return answered(kit, await changeSettings(deps, found.share, body), (status) => kit.answer(status));
    });

    ingress(`shareRemove`, async (c, kit) => {
        const found = await ownShareOf(kit, c.req.param(`id`));
        if (found instanceof Response) {
            return found;
        }
        await removeShare(deps, found.share);
        return kit.answer({ ok: true });
    });

    ingress(`shareList`, async (_c, kit) => {
        const caller = await callerOf(kit);
        if (caller instanceof Response) {
            return caller;
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `ids, when named, are share ids`);
        }
        const limits = shareLimitsOf(deps.config);
        const shares = await listShares(deps, caller, body.ids);
        return kit.answer({
            origin: shareOriginOf(deps.config) ?? ``,
            limits: {
                fileMaxBytes: limits.fileMaxBytes,
                shareMaxBytes: limits.shareMaxBytes,
                accountMaxBytes: limits.accountMaxBytes,
                usedBytes: await accountBytes(deps, caller.ownerId),
            },
            shares,
        });
    });
};

export const shareSandboxRoutes = (deps: ShareDeps) => {
    const app = new Hono<ShareRoutesEnv>();
    app.use(`*`, (c, next) =>
        SHARE_BLOB_UPLOAD.test(c.req.path) ? next() : bodyLimit({ maxSize: JSON_BODY_LIMIT, onError: (refused) => refused.json({ error: `request body too large` }, 413) })(c, next),
    );
    const ingress = ingressServer(app);
    const doors = doorsOf(deps);
    contentRoutes(ingress, deps, doors);
    keepingRoutes(ingress, deps, doors);
    return app;
};
