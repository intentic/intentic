import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
    SESSION_PROOF_HEADER,
    SESSION_PROOF_SKEW_MS,
    sessionProofHeader,
    sessionProofMessage,
} from "@intentic/sandbox-contract/policy/session-proof";
import { newSoftwareDeviceKey, signWithSoftwareKey, type SoftwareDeviceKey } from "@intentic/sandbox-contract/policy/software-device-key";
import { ATTACHMENTS_DIR, LOCKED_STATE_ENTRIES, PLAN_DOCUMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { createSessions } from "../../auth/session.js";
import { fileMembersStore, fileOwnerStore } from "../../auth/auth.js";
import { diskTree } from "../disk-tree.testing.js";
import { unzip } from "../files/download/unzipped.testing.js";
import { sha256Text } from "../files/workspace-files.js";
import { makePipe } from "../named-pipe.testing.js";
import { BY_THE_DAEMON, EDITOR_ORIGIN, HEARD_WRITES } from "./files-daemon.testing.js";

/* EVERY RULE THE WORKSPACE'S FILE ROUTES HOLD A REQUEST TO, each as somebody trying to get round it. The same rules run
against the daemon alone (files-rules.integration.test.ts) and against netd with filesd beside it
(files-beside-netd.integration.test.ts), so what one of the two would hand out and the other would not fails by name.
Not part of the build. */

const DAY_MS = 24 * 60 * 60 * 1000;

/** In every file somebody asking for it below may not have; none of its bytes may be in any answer to them. */
const FORBIDDEN = "MUST-NOT-LEAVE";

export const PEOPLE = {
    owner: "ada@example.com",
    // Changes `web/` by hand, and sees nothing else.
    writer: "wes@example.com",
    // Sees two folders and changes one of them.
    editor: "ed@example.com",
    // Looks at `docs/`.
    viewer: "vic@example.com",
    // Runs agents on `docs/`, and puts files beside what they say to them.
    collaborator: "cole@example.com",
    // Talks to the assistants of `docs/`.
    guest: "gus@example.com",
} as const;
export type Person = keyof typeof PEOPLE;

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a]);
/** Large enough for filesd to answer on the client's own connection. */
export const BIG = randomBytes(3 << 20);

const TREE = {
    "web/index.html": "<h1>hello</h1>\n",
    "web/notes.md": "# notes\n",
    "web/app/main.ts": "export const answer = 42;\n",
    "web/logo.png": PICTURE,
    "web/big.bin": BIG,
    "web/empty.txt": "",
    "web/naïve café.txt": "crème\n",
    "web/.gitignore": "out\n",
    "web/out/bundle.js": "built\n",
    "web/node_modules/dep": { link: "../../node_modules/.pnpm/dep" },
    "node_modules/.pnpm/dep/index.js": "module.exports = 1;\n",
    "web/inside": { link: "app/main.ts" },
    "web/loop": { link: "loop" },
    "web/dangling": { link: "nowhere" },
    "docs/guide.md": "one\ntwo\nthree\n",
    "docs/latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    "docs/utf16.txt": Buffer.from("\ufeffhi\n", "utf16le"),
    "docs/deep/er/most.md": "deep\n",
    "finance/payroll.csv": `${FORBIDDEN}\n`,
    "finance/reports/q1.md": `${FORBIDDEN}\n`,
    "web2/private.txt": `${FORBIDDEN}\n`,
    "readme.md": `${FORBIDDEN}\n`,
    ".git/config": `${FORBIDDEN}\n`,
    [`${PLAN_DOCUMENTS_DIR}/plan.md`]: "the plan\n",
    [`${ATTACHMENTS_DIR}/u1/seen.txt`]: "seen\n",
    // Ways out of `web/` that its own name does not show.
    "web/to-finance": { link: "../finance" },
    "web/payroll.csv": { link: "../finance/payroll.csv" },
    "web/chain.csv": { link: "to-finance/payroll.csv" },
    "web/to-auth": { link: "../.intentic/secrets/auth" },
    "web/owner.json": { link: "../.intentic/identity/owner.json" },
    "web/to-git": { link: "../.git" },
    "web/up": { link: ".." },
} as const;

/** What nobody reads, the owner included: a file at each entry the sandbox keeps, one in each folder. */
const LOCKED = [".git/config", ...[...LOCKED_STATE_ENTRIES].map((entry) => `.intentic/${entry}${/\.\w+$/u.test(entry) ? "" : "/kept.json"}`)];

interface Signed {
    readonly token: string;
    readonly device?: SoftwareDeviceKey;
}

/** One workspace, its people and what they are signed in with. */
export interface FilesWorld {
    readonly root: string;
    readonly history: string;
    readonly outside: string;
    readonly signedIn: (person: Person) => Signed;
    readonly mint: (
        email: string,
        options?: { readonly device?: SoftwareDeviceKey; readonly methods?: ("google" | "host" | "email")[] },
    ) => Promise<string>;
    readonly remove: () => Promise<void>;
}

export const filesWorld = async (): Promise<FilesWorld> => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "files-rules-")));
    const [root, history, outside] = [join(base, "work"), join(base, "history"), join(base, "outside")];
    await diskTree({ "secret.txt": `${FORBIDDEN}\n`, "folder/secret.txt": `${FORBIDDEN}\n` }, outside);
    await diskTree(TREE, root);
    await diskTree(Object.fromEntries(LOCKED.map((path) => [path, `${FORBIDDEN}\n`])), root);
    await diskTree(
        {
            "web/away": { link: outside },
            "web/away.txt": { link: join(outside, "secret.txt") },
            "web/away-too.txt": { link: "../../outside/secret.txt" },
        },
        root,
    );
    makePipe(join(root, "web/pipe"));
    await mkdir(join(history, "identity"), { recursive: true });
    await fileOwnerStore(join(history, "identity/owner.json")).write(PEOPLE.owner);
    const members = fileMembersStore(join(history, "identity/members.json"));
    await members.add(PEOPLE.writer, { tier: "writer", areas: ["web/"] });
    await members.add(PEOPLE.editor, { tier: "writer", areas: ["web/", "docs/"], agents: "off", edit: ["docs/"] });
    await members.add(PEOPLE.viewer, { tier: "viewer", areas: ["docs/"] });
    await members.add(PEOPLE.collaborator, { tier: "collaborator", areas: ["docs/"] });
    await members.add(PEOPLE.guest, { tier: "guest", areas: ["docs/"], agents: "chat" });
    const sessions = createSessions(join(history, "session-secret"));
    const mint: FilesWorld["mint"] = async (email, { device, methods } = {}) =>
        (await sessions.mint({ email, methods: methods ?? ["google"], ...(device === undefined ? {} : { key: device.key }) })).token;
    // The writer's browser holds a key of its own, as every browser since 2026-12 does; the others are of before that.
    const device = newSoftwareDeviceKey();
    const signed = new Map<Person, Signed>();
    for (const person of Object.keys(PEOPLE) as Person[]) {
        signed.set(person, person === "writer" ? { token: await mint(PEOPLE.writer, { device }), device } : { token: await mint(PEOPLE[person]) });
    }
    return {
        root,
        history,
        outside,
        signedIn: (person) => signed.get(person) ?? { token: "" },
        mint,
        remove: () => rm(base, { recursive: true, force: true }),
    };
};

/** A proof for one request, as the page that holds `device` makes it. */
export const proofOf = (token: string, device: SoftwareDeviceKey, at = Date.now()): string => {
    const nonce = randomBytes(16).toString("base64url");
    return sessionProofHeader({ at, nonce, signature: signWithSoftwareKey(device.d, sessionProofMessage(token, at, nonce)) });
};

const bearing = ({ token, device }: Signed): Record<string, string> => ({
    authorization: `Bearer ${token}`,
    ...(device === undefined ? {} : { [SESSION_PROOF_HEADER]: proofOf(token, device) }),
});

/** Where the rules are asked: the daemon alone, or netd with filesd. */
export interface FilesPlace extends FilesWorld {
    // `loopback` asks on the port netd says is this machine's own.
    readonly send: (path: string, init?: RequestInit, loopback?: boolean) => Promise<Response>;
    // Whether an answer is filesd's where filesd is there to give one.
    readonly beside: boolean;
}

interface Ask extends Omit<RequestInit, "headers"> {
    readonly headers?: Record<string, string>;
}

const at = (route: string, path: string, more: Record<string, string> = {}): string =>
    `/workspace/${route}?${new URLSearchParams({ path, ...more })}`;

/** Asks as somebody signed in. */
export const as = (place: FilesPlace, person: Person, path: string, { headers, ...init }: Ask = {}): Promise<Response> =>
    place.send(path, { ...init, headers: { ...bearing(place.signedIn(person)), ...headers } });

const servedBy = (place: FilesPlace, answer: Response, who: "filesd" | "daemon"): void => {
    if (place.beside) {
        expect([answer.url, answer.headers.get(BY_THE_DAEMON) === null ? "filesd" : "daemon"]).toEqual([answer.url, who]);
    }
};

const raw = (place: FilesPlace, person: Person, path: string, ask?: Ask): Promise<Response> => as(place, person, at("raw", path), ask);
const upload = (
    place: FilesPlace,
    person: Person,
    path: string,
    body: string | Uint8Array<ArrayBuffer> | null,
    query: Record<string, string> = {},
    headers: Record<string, string> = {},
): Promise<Response> => as(place, person, at("upload", path, query), { method: "POST", body, headers });
const onDisk = (place: FilesPlace, path: string): Promise<string> => readFile(join(place.root, path), "utf8");

interface Listed {
    readonly entries: readonly {
        readonly name: string;
        readonly path: string;
        readonly type: string;
        readonly ignored?: boolean;
        readonly link?: { readonly to: string; readonly state?: string };
    }[];
    readonly hidden: number;
}
const listed = async (place: FilesPlace, person: Person, path: string, more: Record<string, string> = {}): Promise<Listed> => {
    const answer = await as(place, person, at("children", path, more));
    expect([path, answer.status]).toEqual([path, 200]);
    return (await answer.json()) as Listed;
};
const names = ({ entries }: Listed): string[] => entries.map(({ name }) => name);

const post = async <T>(place: FilesPlace, person: Person, path: string, body: object): Promise<{ readonly status: number; readonly body: T }> => {
    const answer = await as(place, person, path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    return { status: answer.status, body: (await answer.json()) as T };
};
export const mediaTicket = (place: FilesPlace, person: Person, path: string, more: object = {}) =>
    post<{ readonly ticket: string; readonly expiresAt: number }>(place, person, "/workspace/media-ticket", { path, ...more });
export const downloadTicket = (place: FilesPlace, person: Person, paths: readonly string[]) =>
    post<{ readonly ticket: string; readonly filename: string }>(place, person, "/workspace/download-ticket", { paths });
const media = (place: FilesPlace, path: string, ticket: string, ask: Ask & { readonly more?: Record<string, string> } = {}): Promise<Response> =>
    place.send(at("media", path, { ticket, ...ask.more }), ask);
const packed = async (place: FilesPlace, ticket: string): Promise<Record<string, string>> => {
    const answer = await place.send(`/workspace/download?${new URLSearchParams({ ticket })}`);
    expect(answer.status).toBe(200);
    return Object.fromEntries(unzip(Buffer.from(await answer.arrayBuffer())).map(({ name, bytes }) => [name, bytes.toString("latin1")]));
};

/** Every way in turn to be told what is in a file, as `person`; what each said. */
const everyWayAt = async (
    place: FilesPlace,
    person: Person,
    path: string,
): Promise<{ readonly way: string; readonly status: number; readonly text: string }[]> => {
    const ways: [string, () => Promise<Response>][] = [
        ["raw", () => raw(place, person, path)],
        ["file", () => as(place, person, at("file", path))],
        ["children", () => as(place, person, at("children", path))],
        ["parent", () => as(place, person, at("children", dirname(path), { depth: "5" }))],
        ["thumb", () => as(place, person, at("thumb", path))],
        ["media without a ticket", () => as(place, person, at("media", path))],
    ];
    const answers = [];
    for (const [way, ask] of ways) {
        const answer = await ask();
        answers.push({ way, status: answer.status, text: Buffer.from(await answer.arrayBuffer()).toString("latin1") });
    }
    const ticket = await mediaTicket(place, person, path);
    answers.push({
        way: "media ticket",
        status: ticket.status,
        text: ticket.status === 200 ? await (await media(place, path, ticket.body.ticket)).text() : "",
    });
    const download = await downloadTicket(place, person, [path]);
    answers.push({
        way: "download",
        status: download.status,
        text: download.status === 200 ? Object.values(await packed(place, download.body.ticket)).join("\n") : "",
    });
    return answers;
};

const nothingOf = async (place: FilesPlace, person: Person, paths: readonly string[]): Promise<void> => {
    for (const path of paths) {
        for (const { way, status, text } of await everyWayAt(place, person, path)) {
            // A listing's empty answer, or a file said not to be there, is a 200 that gives nothing away.
            expect({ person, path, way, status, leaks: text.includes(FORBIDDEN) }).toEqual({ person, path, way, status, leaks: false });
            if (way === "raw") {
                expect({ person, path, way, refused: status === 400 || status === 403 || status === 404 }).toEqual({
                    person,
                    path,
                    way,
                    refused: true,
                });
            }
        }
    }
};

export interface FilesRule {
    readonly name: string;
    readonly run: (place: FilesPlace) => Promise<void>;
}

export const FILES_RULES: readonly FilesRule[] = [
    {
        name: "a file is served whole with its type, kept by the browser and asked about again",
        run: async (place) => {
            for (const [path, bytes, type] of [
                // No page of the workspace's is ever one on the sandbox's own address.
                ["web/index.html", Buffer.from(TREE["web/index.html"]), "application/octet-stream"],
                ["web/logo.png", PICTURE, "image/png"],
                ["web/empty.txt", Buffer.alloc(0), "application/octet-stream"],
                ["web/naïve café.txt", Buffer.from("crème\n"), "application/octet-stream"],
                ["web/big.bin", BIG, "application/octet-stream"],
            ] as const) {
                const answer = await raw(place, "writer", path);
                expect([path, answer.status, answer.headers.get("content-type"), answer.headers.get("cache-control")]).toEqual([
                    path,
                    200,
                    type,
                    "private, no-cache",
                ]);
                expect([path, answer.headers.get("content-length")]).toEqual([
                    path,
                    place.beside ? String(bytes.length) : answer.headers.get("content-length"),
                ]);
                expect([path, Buffer.from(await answer.arrayBuffer()).equals(bytes)]).toEqual([path, true]);
                servedBy(place, answer, "filesd");
                const again = await raw(place, "writer", path, { headers: { "if-none-match": answer.headers.get("etag") ?? "" } });
                expect([path, again.status, await again.text()]).toEqual([path, 304, ""]);
                servedBy(place, again, "filesd");
            }
            expect((await raw(place, "writer", "web/index.html", { headers: { "if-none-match": 'W/"stale"' } })).status).toBe(200);
            expect((await raw(place, "writer", "web/missing.html")).status).toBe(404);
            expect((await as(place, "writer", "/workspace/raw")).status).toBe(400);
        },
    },
    {
        name: "somebody kept to some folders is given nothing outside them, however the path is spelled",
        run: async (place) => {
            await nothingOf(place, "writer", [
                "finance/payroll.csv",
                "readme.md",
                "web2/private.txt",
                "web/../finance/payroll.csv",
                "./finance//payroll.csv",
            ]);
            await nothingOf(place, "viewer", [
                "finance/reports/q1.md",
                "docs/../web2/private.txt",
                "docs/deep/../../readme.md",
                "docs\\..\\finance\\payroll.csv",
            ]);
            await nothingOf(place, "editor", [
                join(place.root, "finance/payroll.csv"),
                "web/../docs/../finance/payroll.csv",
                "WEB2/private.txt",
                "finance/payroll.csv\0.md",
            ]);
            for (const [person, path, status] of [
                ["writer", "web/index.html", 200],
                ["writer", "docs/guide.md", 403],
                ["viewer", "web/index.html", 403],
                ["viewer", "docs/guide.md", 200],
                ["editor", "web/index.html", 200],
                ["collaborator", "docs/guide.md", 200],
                ["guest", "docs/guide.md", 200],
                ["guest", "web/index.html", 403],
                // Beside a message, so anybody's who may see one.
                ["viewer", `${ATTACHMENTS_DIR}/u1/seen.txt`, 200],
                ["guest", `${ATTACHMENTS_DIR}/u1/seen.txt`, 200],
            ] as const) {
                const answer = await raw(place, person, path);
                expect([person, path, answer.status]).toEqual([person, path, status]);
                servedBy(place, answer, status === 200 ? "filesd" : "daemon");
            }
            const refused = await raw(place, "writer", "finance/payroll.csv");
            expect(await refused.json()).toEqual({ error: "outside your access to this workspace, which holds web" });
        },
    },
    {
        name: "the sandbox's own state is given to nobody, its owner included",
        run: async (place) => {
            await nothingOf(place, "owner", [
                ...LOCKED,
                ".intentic/identity/../identity/owner.json",
                "web/../.git/config",
                "./.intentic//claude.json",
                ".intentic\\secrets\\auth\\kept.json",
            ]);
            for (const path of LOCKED) {
                expect([path, (await raw(place, "owner", path)).status]).toEqual([path, 404]);
            }
            // The plans in it are read like any file.
            expect(await (await raw(place, "owner", `${PLAN_DOCUMENTS_DIR}/plan.md`)).text()).toBe("the plan\n");
            expect(await listed(place, "owner", ".intentic/secrets/auth")).toEqual({ entries: [], hidden: 0 });
        },
    },
    {
        name: "a link is followed only to where its reader could go",
        run: async (place) => {
            await nothingOf(place, "writer", [
                "web/to-finance/payroll.csv",
                "web/payroll.csv",
                "web/chain.csv",
                "web/up/finance/payroll.csv",
                "web/up/readme.md",
            ]);
            await nothingOf(place, "owner", [
                "web/owner.json",
                "web/to-auth/kept.json",
                "web/to-git/config",
                "web/up/.git/config",
                "web/away/secret.txt",
                "web/away.txt",
                "web/away-too.txt",
                "web/away/folder/secret.txt",
            ]);
            for (const [person, path, status] of [
                ["writer", "web/payroll.csv", 403],
                ["owner", "web/owner.json", 404],
                ["owner", "web/away.txt", 400],
                ["writer", "web/inside", 200],
                ["owner", "web/loop", 404],
                ["owner", "web/dangling", 404],
                // Where a package manager keeps what each project links to.
                ["writer", "web/node_modules/dep/index.js", 200],
                ["owner", "web/payroll.csv", 200],
            ] as const) {
                expect([person, path, (await raw(place, person, path)).status]).toEqual([person, path, status]);
            }
            expect(await listed(place, "writer", "web/to-finance")).toEqual({ entries: [], hidden: 0 });
            expect(await listed(place, "owner", "web/to-auth")).toEqual({ entries: [], hidden: 0 });
            expect(await listed(place, "owner", "web/away")).toEqual({ entries: [], hidden: 0 });
        },
    },
    {
        name: "what is no file is not waited on",
        run: async (place) => {
            const start = Date.now();
            for (const path of ["web/pipe", "web/app"]) {
                expect([path, (await raw(place, "owner", path)).status]).toEqual([path, 404]);
                expect(await (await as(place, "owner", at("file", path))).json()).toEqual({ present: false, path });
            }
            expect(Date.now() - start).toBeLessThan(2_000);
        },
    },
    {
        name: "a folder lists what its reader may know of, and looks into nothing else",
        run: async (place) => {
            const web = await as(place, "writer", at("children", "web"));
            servedBy(place, web, "filesd");
            const { entries, hidden } = (await web.json()) as Listed;
            expect(hidden).toBe(0);
            const byName = new Map(entries.map((entry) => [entry.name, entry]));
            expect(byName.get("out")).toEqual({ name: "out", path: "web/out", type: "dir", ignored: true });
            expect(byName.get("app")).toEqual({ name: "app", path: "web/app", type: "dir" });
            expect(byName.get("index.html")).toEqual({
                name: "index.html",
                path: "web/index.html",
                type: "file",
                size: 15,
                mtime: Math.round((await stat(join(place.root, "web/index.html"))).mtimeMs),
            } as never);
            expect([byName.get("dangling")?.link, byName.get("away")?.link]).toEqual([
                { to: "nowhere", state: "broken" },
                { to: place.outside, state: "outside" },
            ]);
            // On the way down to the one folder they have, and nothing beside it.
            const nested = await place.mint(PEOPLE.viewer);
            const outer = await place.send(at("children", "docs/deep"), { headers: { authorization: `Bearer ${nested}` } });
            expect(names((await outer.json()) as Listed)).toEqual(["er"]);
            expect((await as(place, "viewer", at("children", "finance"))).status).toBe(403);
            // Asked to go deep, no link that leads out of their folders is gone into.
            for (const [person, depth] of [
                ["writer", "5"],
                ["owner", "5"],
            ] as const) {
                const paths = (await listed(place, person, "web", { depth })).entries.map(({ path }) => path);
                expect(paths).toContain("web/app/main.ts");
                expect(paths.filter((path) => /^web\/(?:away|to-auth|to-git)\//u.test(path))).toEqual([]);
                expect(paths.filter((path) => path.startsWith("web/to-finance/"))).toEqual(
                    person === "owner" ? ["web/to-finance/reports", "web/to-finance/payroll.csv", "web/to-finance/reports/q1.md"] : [],
                );
            }
            expect(await listed(place, "owner", "web/missing")).toEqual({ entries: [], hidden: 0 });
            expect(await listed(place, "owner", "web/index.html")).toEqual({ entries: [], hidden: 0 });
            expect((await as(place, "owner", at("children", "../outside"))).status).toBeLessThan(500);
        },
    },
    {
        name: "text comes as the window asked for, and what is not UTF-8 is still made sense of",
        run: async (place) => {
            const file = async (path: string, more: Record<string, string> = {}): Promise<unknown> =>
                (await as(place, "viewer", at("file", path, more))).json();
            expect(await file("docs/guide.md")).toEqual({
                present: true,
                path: "docs/guide.md",
                shared: true,
                content: "one\ntwo\nthree\n",
                size: 14,
                offset: 0,
                bytes: 14,
            });
            expect(await file("docs/guide.md", { offset: "-7", limit: "64" })).toEqual({
                present: true,
                path: "docs/guide.md",
                shared: true,
                content: "three\n",
                size: 14,
                offset: 8,
                bytes: 6,
            });
            expect(await file("docs/guide.md", { offset: "4", limit: "6" })).toMatchObject({ content: "two\n", offset: 4 });
            expect(await file("docs/latin1.txt")).toMatchObject({ present: true, lossy: true });
            expect(await file("docs/utf16.txt")).toMatchObject({ present: true, content: "hi\n" });
            expect(await file("docs/missing.md")).toEqual({ present: false, path: "docs/missing.md" });
            expect((await as(place, "viewer", at("file", "../../etc/passwd"))).status).toBe(403);
            expect((await as(place, "owner", at("file", "../../etc/passwd"))).status).toBe(400);
        },
    },
    {
        name: "a media ticket opens one file, in ranges, for whoever asked for it",
        run: async (place) => {
            const { body: held } = await mediaTicket(place, "writer", "web/big.bin");
            const part = await media(place, "web/big.bin", held.ticket, { headers: { range: "bytes=1000-1999" } });
            expect([part.status, part.headers.get("content-range"), part.headers.get("cache-control")]).toEqual([
                206,
                `bytes 1000-1999/${BIG.length}`,
                "no-store",
            ]);
            expect(Buffer.from(await part.arrayBuffer()).equals(BIG.subarray(1000, 2000))).toBe(true);
            servedBy(place, part, "filesd");
            const whole = await media(place, "web/big.bin", held.ticket);
            expect([whole.status, whole.headers.get("accept-ranges"), Buffer.from(await whole.arrayBuffer()).equals(BIG)]).toEqual([
                200,
                "bytes",
                true,
            ]);
            expect(
                Buffer.from(await (await media(place, "web/big.bin", held.ticket, { headers: { range: "bytes=-10" } })).arrayBuffer()).equals(
                    BIG.subarray(-10),
                ),
            ).toBe(true);
            const past = await media(place, "web/big.bin", held.ticket, { headers: { range: `bytes=${BIG.length}-` } });
            expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${BIG.length}`]);
            const saved = await media(place, "web/naïve café.txt", (await mediaTicket(place, "writer", "web/naïve café.txt")).body.ticket, {
                more: { download: "" },
            });
            expect(saved.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("naïve café.txt")}`);
            // The same ticket on anything else, a made-up one, and none.
            for (const [path, ticket] of [
                ["web/index.html", held.ticket],
                ["finance/payroll.csv", held.ticket],
                ["web/big.bin", randomBytes(32).toString("base64url")],
                ["web/big.bin", ""],
            ] as const) {
                expect([path, (await media(place, path, ticket)).status]).toEqual([path, 401]);
            }
            // Spelled so that a careless reader of the address sees the ticket's own file.
            const twice = await place.send(`/workspace/media?path=web/big.bin&ticket=${held.ticket}&path=finance/payroll.csv`);
            expect(Buffer.from(await twice.arrayBuffer()).toString("latin1")).not.toContain(FORBIDDEN);
            const swapped = await place.send(`/workspace/media?path=finance/payroll.csv&ticket=${held.ticket}&path=web/big.bin`);
            expect(swapped.status).toBe(401);
            expect((await place.send(`/workspace/download?ticket=${held.ticket}`)).status).toBe(401);
            expect((await place.send(at("raw", "web/big.bin", { ticket: held.ticket }))).status).toBe(401);
        },
    },
    {
        name: "a download holds what its reader could open, whatever the folder links to",
        run: async (place) => {
            const { body: held } = await downloadTicket(place, "writer", ["web", "docs"].slice(0, 1));
            expect(held.filename).toBe("web.zip");
            const mine = await packed(place, held.ticket);
            expect(mine["web/index.html"]).toBe(TREE["web/index.html"]);
            expect(Buffer.from(mine["web/big.bin"] ?? "", "latin1").equals(BIG)).toBe(true);
            expect(mine["web/inside"]).toBe(TREE["web/app/main.ts"]);
            expect(Object.entries(mine).filter(([, text]) => text.includes(FORBIDDEN))).toEqual([]);
            expect(Object.keys(mine).filter((name) => /payroll|chain|owner|away|to-|up\//u.test(name))).toEqual([]);
            // The owner's holds the payroll, and still none of what the sandbox keeps.
            const theirs = await packed(place, (await downloadTicket(place, "owner", ["web"])).body.ticket);
            expect(
                Object.entries(theirs)
                    .filter(([, text]) => text.includes(FORBIDDEN))
                    .map(([name]) => name),
            ).toEqual(["web/chain.csv", "web/payroll.csv"]);
            const all = await packed(place, (await downloadTicket(place, "owner", [".intentic", "readme.md"])).body.ticket);
            expect(
                Object.entries(all)
                    .filter(([, text]) => text.includes(FORBIDDEN))
                    .map(([name]) => name),
            ).toEqual(["readme.md"]);
            expect((await downloadTicket(place, "writer", ["web/index.html", "finance/payroll.csv"])).status).toBe(403);
            expect((await place.send("/workspace/download?ticket=made-up")).status).toBe(401);
            expect((await place.send("/workspace/download")).status).toBe(401);
        },
    },
    {
        name: "a write lands whole, where its writer may change files, and nowhere else",
        run: async (place) => {
            const heard = async (): Promise<number> => (await readFile(join(place.history, HEARD_WRITES), "utf8").catch(() => "")).length;
            const before = await heard();
            const saved = await upload(place, "writer", "web/new/deep/page.html", "<p>new</p>", { mtime: "1700000000000" });
            expect([saved.status, await saved.json()]).toEqual([200, { ok: true }]);
            servedBy(place, saved, "filesd");
            expect(await onDisk(place, "web/new/deep/page.html")).toBe("<p>new</p>");
            expect((await stat(join(place.root, "web/new/deep/page.html"))).mtimeMs).toBe(1_700_000_000_000);
            while ((await heard()) === before) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            // A time no disk can keep is no reason to refuse the file.
            const late = await upload(place, "writer", "web/new/late.txt", "late", { mtime: "999999999999999" });
            expect([late.status, await onDisk(place, "web/new/late.txt")]).toEqual([200, "late"]);
            servedBy(place, late, "filesd");
            // Over what is there, shorter than it; in parts; packed on the way; nothing at all.
            expect((await upload(place, "writer", "web/new/deep/page.html", "ab")).status).toBe(200);
            expect((await upload(place, "writer", "web/new/deep/page.html", "cd", { offset: "2" })).status).toBe(200);
            expect(await onDisk(place, "web/new/deep/page.html")).toBe("abcd");
            expect((await upload(place, "writer", "web/new/deep/page.html", null, { offset: "4" })).status).toBe(200);
            expect(await onDisk(place, "web/new/deep/page.html")).toBe("abcd");
            expect(
                (await upload(place, "writer", "web/new/packed.txt", new Uint8Array(gzipSync("packed")), {}, { "content-encoding": "gzip" })).status,
            ).toBe(200);
            expect(await onDisk(place, "web/new/packed.txt")).toBe("packed");
            expect((await upload(place, "writer", "web/new/packed.txt", null)).status).toBe(200);
            expect(await onDisk(place, "web/new/packed.txt")).toBe("");
            expect((await upload(place, "writer", "web/new/packed.txt", "x", {}, { "content-encoding": "compress" })).status).toBe(415);
            for (const offset of ["-1", "1.5", "x"]) {
                expect([offset, (await upload(place, "writer", "web/new/packed.txt", "x", { offset })).status]).toEqual([offset, 400]);
            }
            expect((await upload(place, "writer", "web/new/packed.txt", "x", { offset: String(10 * 1024 ** 3) })).status).toBe(413);
            // A file written over keeps what else it is.
            expect((await stat(join(place.root, "web/new/packed.txt"))).mode & 0o111).toBe(0);
        },
    },
    {
        name: "a save over a file that moved on is refused",
        run: async (place) => {
            const saved = "saved\n";
            expect((await upload(place, "owner", "docs/shared.md", saved)).status).toBe(200);
            const mine = await upload(place, "owner", "docs/shared.md", "mine\n", {}, { "x-intentic-base-hash": sha256Text(saved) });
            expect(mine.status).toBe(200);
            const theirs = await upload(place, "owner", "docs/shared.md", "theirs\n", {}, { "x-intentic-base-hash": sha256Text(saved) });
            expect([theirs.status, await theirs.json()]).toEqual([409, { error: "the file changed on disk since it was read" }]);
            servedBy(place, theirs, "filesd");
            expect(await onDisk(place, "docs/shared.md")).toBe("mine\n");
            expect((await upload(place, "owner", "docs/never-there.md", "x", {}, { "x-intentic-base-hash": sha256Text("") })).status).toBe(409);
            expect(existsSync(join(place.root, "docs/never-there.md"))).toBe(false);
        },
    },
    {
        name: "nobody writes outside the folders they change, into the sandbox's state, or through a link to either",
        run: async (place) => {
            const refused = async (person: Person, path: string, statuses: readonly number[]): Promise<void> => {
                const answer = await upload(place, person, path, "planted");
                expect({ person, path, status: answer.status }).toEqual({
                    person,
                    path,
                    status: statuses.includes(answer.status) ? answer.status : statuses[0]!,
                });
            };
            await refused("writer", "finance/planted.csv", [403]);
            await refused("writer", "web/../finance/planted.csv", [403]);
            await refused("writer", "web/to-finance/planted.csv", [403]);
            await refused("writer", "web2/planted.txt", [403]);
            await refused("writer", "docs/planted.md", [403]);
            // Seeing is not changing.
            await refused("editor", "web/planted.txt", [403]);
            await refused("viewer", "docs/planted.md", [403]);
            await refused("collaborator", "docs/planted.md", [403]);
            await refused("guest", "docs/planted.md", [403]);
            for (const path of LOCKED) {
                await refused("owner", path, [404]);
            }
            await refused("owner", "web/to-auth/planted.json", [404]);
            await refused("owner", "web/owner.json", [404]);
            await refused("owner", "web/away/planted.txt", [400]);
            await refused("owner", "web/away.txt", [400]);
            await refused("owner", "../planted.txt", [400]);
            await refused("owner", join(place.outside, "planted.txt"), [400]);
            expect((await as(place, "owner", "/workspace/upload", { method: "POST", body: "x" })).status).toBe(400);
            expect(existsSync(join(place.root, "finance/planted.csv"))).toBe(false);
            expect(existsSync(join(place.outside, "planted.txt"))).toBe(false);
            expect(existsSync(join(place.root, ".intentic/secrets/auth/planted.json"))).toBe(false);
            expect(await readFile(join(place.outside, "secret.txt"), "utf8")).toBe(`${FORBIDDEN}\n`);
            for (const path of LOCKED) {
                expect([path, await onDisk(place, path)]).toEqual([path, `${FORBIDDEN}\n`]);
            }
            // The rest of the sandbox's state is the owner's to write, and theirs alone.
            expect((await upload(place, "owner", ".intentic/config/prompt.md", "be brief")).status).toBe(200);
            await refused("writer", ".intentic/config/prompt.md", [403]);
            expect((await upload(place, "editor", "docs/mine.md", "mine")).status).toBe(200);
            // A file beside a message: whoever may send one.
            const attachment = `${ATTACHMENTS_DIR}/${randomUUID()}/note.txt`;
            for (const [person, status] of [
                ["collaborator", 200],
                ["viewer", 403],
                ["guest", 200],
            ] as const) {
                expect([person, (await upload(place, person, attachment, person)).status]).toEqual([person, status]);
            }
            await refused("collaborator", `${ATTACHMENTS_DIR}/../../../../docs/planted.md`, [403]);
        },
    },
    {
        name: "a write that stops half way leaves the file as it was",
        run: async (place) => {
            expect((await upload(place, "owner", "docs/whole.txt", "whole")).status).toBe(200);
            const stopped = new AbortController();
            const body = new ReadableStream<Uint8Array>({
                start: (controller) => controller.enqueue(new Uint8Array(100_000)),
                pull: async (controller) => {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    stopped.abort();
                    controller.error(new Error("the browser is gone"));
                },
            });
            await as(place, "owner", at("upload", "docs/whole.txt"), { method: "POST", body, signal: stopped.signal, duplex: "half" } as Ask).catch(
                () => undefined,
            );
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(await onDisk(place, "docs/whole.txt")).toBe("whole");
            const { entries } = await listed(place, "owner", "docs");
            expect(entries.map(({ name }) => name).filter((name) => name.includes("whole"))).toEqual(["whole.txt"]);
        },
    },
    {
        name: "nobody without a session that stands is given anything",
        run: async (place) => {
            const path = at("raw", "web/index.html");
            const status = async (headers: Record<string, string>): Promise<number> => (await place.send(path, { headers })).status;
            const owner = place.signedIn("owner").token;
            expect(await status({})).toBe(401);
            for (const bearer of ["", "made-up", `${owner}x`, owner.slice(0, -4), `${owner.split(".").slice(0, 2).join(".")}.`]) {
                expect([bearer, await status({ authorization: `Bearer ${bearer}` })]).toEqual([bearer, 401]);
            }
            expect(await status({ authorization: `Basic ${Buffer.from("ada:x").toString("base64")}` })).toBe(401);
            expect(await status({ authorization: `Bearer ${await place.mint("stranger@example.com")}` })).toBe(403);
            // The owner's address in other letters is the owner's.
            expect(await status({ authorization: `Bearer ${await place.mint("ADA@Example.com")}` })).toBe(200);
            // An owner who signs in with Google is not let in on the platform's word.
            expect(await status({ authorization: `Bearer ${await place.mint(PEOPLE.owner, { methods: ["email"] })}` })).toBe(403);
            // A session the machine minted opens nothing but its own port, whatever the request says of itself.
            const machine = await place.mint(PEOPLE.owner, { methods: ["host"] });
            expect(await status({ authorization: `Bearer ${machine}` })).toBe(401);
            if (place.beside) {
                expect(await status({ authorization: `Bearer ${machine}`, "x-intentic-listener": "loopback" })).toBe(401);
                expect((await place.send(path, { headers: { authorization: `Bearer ${machine}` } }, true)).status).toBe(200);
                expect((await place.send(path, { headers: { authorization: `Bearer ${machine}`, "x-intentic-lan-door": "1" } }, true)).status).toBe(
                    401,
                );
            }
        },
    },
    {
        name: "a session bound to a device opens for what that device signed, once",
        run: async (place) => {
            const { token, device } = place.signedIn("writer");
            const path = at("raw", "web/index.html");
            const status = async (proof?: string): Promise<number> =>
                (
                    await place.send(path, {
                        headers: { authorization: `Bearer ${token}`, ...(proof === undefined ? {} : { [SESSION_PROOF_HEADER]: proof }) },
                    })
                ).status;
            const proof = proofOf(token, device!);
            expect([await status(), await status(proof), await status(proof)]).toEqual([401, 200, 401]);
            // Taken on a route of the daemon's, it opens no file; taken for a file, no route.
            const other = proofOf(token, device!);
            const health = (used: string): Promise<Response> =>
                place.send(at("thumb", "web/logo.png"), { headers: { authorization: `Bearer ${token}`, [SESSION_PROOF_HEADER]: used } });
            expect((await health(other)).status).not.toBe(401);
            expect(await status(other)).toBe(401);
            expect((await health(proof)).status).toBe(401);
            expect(await status(proofOf(token, newSoftwareDeviceKey()))).toBe(401);
            expect(await status(proofOf(token, device!, Date.now() - SESSION_PROOF_SKEW_MS - 5_000))).toBe(401);
            expect(await status(proofOf(token, device!, Date.now() + DAY_MS))).toBe(401);
            expect(await status(proofOf("another token", device!))).toBe(401);
            expect(await status("nonsense")).toBe(401);
        },
    },
    {
        name: "another site's page reads nothing, and every answer says how it may be used",
        run: async (place) => {
            const mine = await raw(place, "owner", "web/index.html", { headers: { origin: EDITOR_ORIGIN } });
            const theirs = await raw(place, "owner", "web/index.html", { headers: { origin: "https://elsewhere.example" } });
            for (const [answer, admitted] of [
                [mine, EDITOR_ORIGIN],
                [theirs, null],
            ] as const) {
                expect([
                    answer.status,
                    answer.headers.get("access-control-allow-origin"),
                    answer.headers.get("x-content-type-options"),
                    answer.headers.get("referrer-policy"),
                ]).toEqual([200, admitted, "nosniff", "no-referrer"]);
                expect(answer.headers.get("vary")?.toLowerCase()).toContain("origin");
                servedBy(place, answer, "filesd");
            }
            const asked = (origin: string): Promise<Response> =>
                place.send(at("raw", "web/index.html"), {
                    method: "OPTIONS",
                    headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
                });
            expect((await asked(EDITOR_ORIGIN)).headers.get("access-control-allow-origin")).toBe(EDITOR_ORIGIN);
            expect((await asked("https://elsewhere.example")).headers.get("access-control-allow-origin")).toBe(null);
        },
    },
    {
        name: "a request that speaks for netd is not believed",
        run: async (place) => {
            const pass = `serve ${JSON.stringify({ version: 1, root: place.root, rules: { state: "", locked: [], unlocked: [], attachments: "", ignoredNames: [], ignoredFolders: [] }, reach: { as: "person", read: { kind: "everything" }, edit: { kind: "everything" }, reads: true, writes: true, attaches: true }, headers: [] })}`;
            for (const word of [pass, "serve", "written", "hand"]) {
                const answer = await raw(place, "writer", "finance/payroll.csv", { headers: { "x-intentic-files": word } });
                expect([word, answer.status, answer.headers.get("x-intentic-files")]).toEqual([word, 403, null]);
                expect((await place.send(at("raw", "web/index.html"), { headers: { "x-intentic-files": word } })).status).toBe(401);
            }
        },
    },
];
