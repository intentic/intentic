import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import { s2sIdentityRawRoutes } from "../../s2s/identity/identity.routes.js";
import { createS2sIdentity } from "../../s2s/identity/s2s-identity.js";
import { hostUrl, identityFetcher } from "../../s2s/s2s-wiring.js";
import { copyDoorsOf } from "../copies-door.routes.js";
import type { CopyKind, Placing } from "../kind.js";
import { type CopiesEngine, createCopiesEngine } from "./copies-engine.js";
import type { VolumeRoom } from "./target/disk-room.js";
import { type CopyLink, createLink, linkFrom } from "./target/link.js";
import { copyThreads } from "./threads/copy-threads.js";
import type { CopyOfferWord } from "./words.js";

// TWO SANDBOXES THAT COPY FROM EACH OTHER, for suites: each a whole engine with a real identity over a temp directory,
// served on a port of 127.0.0.1 under the daemon's own routes, with kinds of the suite's own. What stands between them (the
// relay) is `relay`, which may change, cut or hold back what the doors answer. One can be taken off the air and put back
// (`offline`), and killed and started again over the same directories (`restart`). Integration suites only.

export type Relay = (path: string, response: Response) => Response | Promise<Response>;

export interface CopySandbox {
    readonly name: string;
    readonly root: string;
    readonly workspace: string;
    readonly engine: () => CopiesEngine;
    // What the kinds here hold beside files, by name: a fake secret store.
    readonly secrets: Map<string, string>;
    relay: Relay | undefined;
    policy: OrgPolicy | undefined;
    // What the disk says of itself; absent, the real one.
    volume: VolumeRoom | undefined;
    now: () => number;
    readonly logged: string[];
    readonly offline: () => Promise<void>;
    readonly online: () => Promise<void>;
    // This side's own way to a source, for a suite that asks what no engine would.
    readonly link: (offer: CopyOfferWord) => Promise<CopyLink>;
    // Stopped as an update stops it, and started again over the same volumes.
    readonly restart: () => Promise<void>;
    // The process gone without a word, whatever it was in the middle of, and another in its place.
    readonly crash: () => Promise<void>;
    readonly close: () => Promise<void>;
}

export interface CopySandboxOptions {
    readonly kinds: (sandbox: Pick<CopySandbox, "workspace" | "secrets">) => readonly CopyKind[];
}

const listen = async (app: Hono<AppEnv>, port = 0): Promise<ServerType> => {
    const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    return server;
};

const closed = async (server: ServerType): Promise<void> =>
    new Promise<void>((resolve) => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) {
            server.closeAllConnections();
        }
    });

export const copySandbox = async (name: string, options: CopySandboxOptions): Promise<CopySandbox> => {
    const root = mkdtempSync(join(tmpdir(), `copies-${name}-`));
    const workspace = join(root, "workspace");
    const historyRoot = join(root, "history");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(historyRoot, { recursive: true });
    const app = new Hono<AppEnv>();
    let server: ServerType | undefined = await listen(app);
    // SAFETY: a server listening on a TCP port answers its address as AddressInfo.
    const { port } = server.address() as AddressInfo;
    const host = `127.0.0.1:${port}`;
    const identity = createS2sIdentity({
        keysPath: join(root, "auth", "sandbox-identity.json"),
        domainsPath: join(historyRoot, "s2s", "identity-domains.json"),
        attestationsPath: join(historyRoot, "s2s", "identity-attestations.json"),
        self: () => ({ sandbox: `${name}-sandbox`, name, host }),
        resolveTxt: async () => ({ kind: "missing" }),
        now: Date.now,
    });
    const logged: string[] = [];
    const log = (fields: unknown, message?: string): void =>
        void logged.push(`${message ?? ""} ${JSON.stringify(fields, (_, value: unknown) => (value instanceof Error ? value.message : value))}`);
    const secrets = new Map<string, string>();
    const sandbox: CopySandbox = {
        name,
        root,
        workspace,
        secrets,
        engine: () => engine,
        relay: undefined,
        policy: undefined,
        volume: undefined,
        now: Date.now,
        logged,
        offline: async () => {
            if (server !== undefined) {
                await closed(server);
                server = undefined;
            }
        },
        online: async () => {
            server ??= await listen(app, port);
        },
        restart: async () => {
            await engine.stop();
            engine = composed();
            await engine.resume();
        },
        crash: async () => {
            engine = composed();
            await engine.resume();
        },
        link: async (offer) =>
            createLink({ ...network, identity: () => identity, threads, now: () => sandbox.now() }, await linkFrom(network, offer)),
        close: async () => {
            await threads.close();
            await engine.stop();
            await sandbox.offline();
            await rm(root, { recursive: true, force: true });
        },
    };
    const kinds = options.kinds(sandbox);
    const threads = copyThreads(1);
    const network = {
        urlOf: hostUrl,
        hostProblem: () => undefined,
        fetchIdentity: identityFetcher(async (url, init) => fetch(url, init)),
        fetch: async (url: string, init: RequestInit) => await fetch(url, init),
    };
    const composed = (): CopiesEngine =>
        createCopiesEngine({
            kinds: () => kinds,
            historyRoot,
            workspaceRoot: workspace,
            identity: () => identity,
            sandboxId: async () => `${name}-id`,
            policy: async () => sandbox.policy,
            key: async () => Buffer.alloc(32, 7),
            network,
            threads: copyThreads(2),
            hold: () => () => undefined,
            changed: () => undefined,
            now: () => sandbox.now(),
            logger: { info: log, warn: log },
            volume: async (path) => {
                if (sandbox.volume !== undefined) {
                    return sandbox.volume;
                }
                await mkdir(path, { recursive: true });
                return { free: 1e12, total: 1e12 };
            },
            backoff: { floorMs: 20, capMs: 100 },
        });
    let engine = composed();
    app.use(async (c, next) => {
        await next();
        const { relay } = sandbox;
        if (relay !== undefined && c.res.status === 200) {
            c.res = await relay(c.req.path, c.res);
        }
    });
    serveRawRoutes(app, {
        ...s2sIdentityRawRoutes({ s2sIdentity: identity }),
        // Through `engine`, so a restarted one answers.
        ...copyDoorsOf({ open: async (request) => engine.door.open(request), ask: async (...asked) => engine.door.ask(...asked) }),
    });
    return sandbox;
};

/** The whole of the editor's part: asks here, offers there, and reads the plan here. */
export const planFrom = async (to: CopySandbox, from: CopySandbox, credentials = true) => {
    const { offer } = await from.engine().offer(await to.engine().request(), credentials, "owner@example.com");
    return await to.engine().plan(offer, "owner@example.com");
};

export const jobOf = async (sandbox: CopySandbox, id: string): Promise<CopyJob> => {
    const job = (await sandbox.engine().state()).jobs.find((held) => held.id === id);
    if (job === undefined) {
        throw new Error(`no job ${id}`);
    }
    return job;
};

/** A job once `check` holds of it. */
export const jobWhen = async (sandbox: CopySandbox, id: string, check: (job: CopyJob) => boolean, ms = 15_000): Promise<CopyJob> => {
    const deadline = Date.now() + ms;
    for (;;) {
        const job = await jobOf(sandbox, id);
        if (check(job)) {
            return job;
        }
        if (Date.now() > deadline) {
            throw new Error(`never: ${JSON.stringify(job, undefined, 1)}\n${sandbox.logged.join("\n")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
};

/** Waits for what no job says: something said to the other side, or done behind an answer. */
export const until = async (check: () => Promise<boolean>, ms = 5000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) {
            throw new Error("never");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
};

/** Whether a copy still reads from this sandbox. */
export const beingRead = async (sandbox: CopySandbox): Promise<boolean> =>
    (await sandbox.engine().state()).offers?.some(({ copying }) => copying) === true;

export const ended = (job: CopyJob): boolean => job.endedAt !== undefined;

/** A folder of `things/` each: what a kind over files is, at its plainest. */
export const thingKind = ({ workspace }: Pick<CopySandbox, "workspace">, more: Partial<CopyKind> = {}): CopyKind => {
    const home = join(workspace, "things");
    const at = (id: string): string => join(home, id.slice("files:".length));
    return {
        kind: "files",
        list: async ({ fingerprint }) =>
            await Promise.all(
                (await readdir(home).catch(() => [])).map(async (name) => ({
                    id: `files:${name}`,
                    label: name,
                    credentials: false,
                    fingerprint: fingerprint(name, ...(await contentsOf(join(home, name)))),
                    bytes: 1,
                })),
            ),
        pack: async (id) => ({ document: { name: at(id) }, trees: [{ name: "data", from: at(id), onto: "workspace" }] }),
        place: async ({ id, tree, keep }) => {
            const kept = join(await keep("workspace"), "before");
            const staged = tree("data");
            if (staged !== undefined) {
                await mkdir(home, { recursive: true });
                await rename(at(id), kept).catch(() => undefined);
                await rename(staged, at(id));
            }
            return { undo: { kept } };
        },
        undo: async (id, undo) => {
            await rm(at(id), { recursive: true, force: true });
            await rename((undo as { kept: string }).kept, at(id)).catch(() => undefined);
        },
        ...more,
    };
};

/** A value in a store, all of it a credential. */
export const secretKind = ({ secrets }: Pick<CopySandbox, "secrets">, more: Partial<CopyKind> = {}): CopyKind => ({
    kind: "secret",
    list: async ({ fingerprint }) =>
        [...secrets].map(([name, value]) => ({ id: `secret:${name}`, label: name, credentials: true, fingerprint: fingerprint(value) })),
    pack: async (id) => ({ document: { value: secrets.get(id.slice("secret:".length)) }, trees: [] }),
    place: async ({ id, document }: Placing) => {
        const name = id.slice("secret:".length);
        const before = secrets.get(name);
        secrets.set(name, (document as { value: string }).value);
        return { undo: { before: before ?? null } };
    },
    undo: async (id, undo) => {
        const { before } = undo as { before: string | null };
        if (before === null) {
            secrets.delete(id.slice("secret:".length));
        } else {
            secrets.set(id.slice("secret:".length), before);
        }
    },
    ...more,
});

/** Every file below a folder, whole, by path. One the daemon renames meanwhile has all of them read again, under the names
 *  they have then: skipped, it would be a file nobody looked into. */
export const filesBelow = async (root: string, tries = 20): Promise<ReadonlyMap<string, Buffer>> => {
    const names = (await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
    try {
        return new Map(
            await Promise.all(
                names.map(async (entry): Promise<[string, Buffer]> => {
                    const path = join(entry.parentPath, entry.name);
                    return [path.slice(root.length + 1), await readFile(path)];
                }),
            ),
        );
    } catch (error) {
        if (tries > 1 && error instanceof Error && "code" in error && error.code === "ENOENT") {
            return await filesBelow(root, tries - 1);
        }
        throw error;
    }
};

/** The same as lines to compare: a short file by its bytes, a long one by its digest. */
export const contentsOf = async (root: string): Promise<string[]> =>
    [...(await filesBelow(root))]
        .map(([path, bytes]) => `${path}=${bytes.length <= 150 ? bytes.toString("base64") : createHash("sha256").update(bytes).digest("hex")}`)
        .toSorted();

export const filed = async (root: string, files: Readonly<Record<string, string | Uint8Array>>): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), content);
    }
};
