import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_FEATURE_FILE_COPY, type DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { S2S_MESSAGE_BYTES_MAX, S2sContactSchema, type S2sThreadMessage, S2sThreadSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { SendJob, SendSource, SendTarget } from "@intentic/sandbox-contract/schemas/sends";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { Hono } from "hono";
import { type AppEnv, contextAs, type OrpcContext } from "../app-env.js";
import type { Caller } from "../auth/auth.js";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import { services } from "../harness/route-services.testing.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s/s2s.testing.js";
import { mintDownloadPass } from "../webext/download-pass.js";
import { createWebExtDownloadRoute } from "../webext/webext.routes.js";
import type { PcFile } from "../filing/pc/pc-desk.js";
import { workspacePaths } from "../workspace/workspace.js";
import type { Services } from "../composition.js";
import { createDownloadsListRoutes } from "./downloads.routes.js";
import { createSends } from "./jobs.js";
import { createSendsRoutes } from "./sends.routes.js";
import type { HostClient } from "../hosts/host-peer.js";
import type { SandboxWay } from "./targets.js";
import { sendUploadRoute } from "./uploads.js";
import { OWNER_REACH, personActor } from "../auth/actor.js";

/* "SEND TO…" between two sandboxes over HTTP: files of one's workspace into the other's Downloads and into its messages,
 * past what one message or one request holds, over a way that drops and one that never answers, and what each person is
 * shown on either side. */

const OWNER_A = "owner@a.test";
const OWNER_B = "owner@b.test";
const VIC = "vic@a.test";
const owner = (email: string) => ({ email, tier: "owner" }) satisfies Caller;

let made: S2sDaemon[] = [];
let roots: string[] = [];
afterEach(async () => {
    await Promise.all(made.map((daemon) => daemon.close()));
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    made = [];
    roots = [];
});

const context = (caller: Caller): OrpcContext =>
    contextAs(personActor({ ...caller, methods: ["google"] }), { headers: new Headers(), method: "POST", url: "/sends" });
const ADA = context(owner(OWNER_A));

// A computer that hands over one file, and goes quiet over the other.
const PLAN = Buffer.from("the plan");
const LAPTOP_FACTS = unstubbed<DeviceFacts>("facts", { features: [DEVICE_FEATURE_FILE_COPY] });
const laptop = unstubbed<HostClient>("laptop", {
    copyFile: async (op) => {
        if (op.op === "get-open") {
            quiet = op.path.endsWith("quiet.txt");
            return { path: op.path, kind: "file", size: PLAN.byteLength, name: op.path.slice(op.path.lastIndexOf("\\") + 1), executable: false };
        }
        if (op.op === "get-chunk") {
            if (quiet) {
                throw new Error("the link dropped");
            }
            return { data: PLAN.toString("base64"), sha256: createHash("sha256").update(PLAN).digest("hex") };
        }
        return {};
    },
});
let quiet = false;

const withPc = (onPc: PcFile[] = []) => unstubbed<Services["filing"]>("filing", { pcFiles: async () => onPc });

const bench = async () => {
    const root = await mkdtemp(join(tmpdir(), "sends-"));
    roots.push(root);
    const tickets = createMediaTickets();
    const theirs = await mkdtemp(join(tmpdir(), "sends-there-"));
    roots.push(theirs);
    const door = createWebExtDownloadRoute({
        webexts: unstubbed<Services["webexts"]>("webexts", { verify: async () => ({ kind: "unknown" }) }),
        workspace: workspacePaths(theirs),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined }),
        mediaTickets: tickets,
        history: unstubbed<Services["history"]>("history", { notifyUserWrite: () => undefined }),
    });
    const a = await s2sDaemon("a", { roster: { [OWNER_A]: owner(OWNER_A), [VIC]: { email: VIC, tier: "viewer" } } });
    const b = await s2sDaemon("b", { roster: { [OWNER_B]: owner(OWNER_B) }, routes: () => ({ "POST /system/webext/download": door }) });
    made.push(a, b);
    const onPc: PcFile[] = [];
    const held = services({
        workspace: workspacePaths(root),
        s2s: a.s2s,
        ownerEmail: async () => OWNER_A,
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", {
            client: (id) => (id === "ada-laptop" ? laptop : undefined),
            online: () => true,
            state: () => unstubbed<ReturnType<Services["hostHub"]["state"]>>("state", { facts: LAPTOP_FACTS }),
        }),
        sends: createSends({ now: Date.now, changed: () => undefined, failed: (error) => failures.push(error) }),
        filing: withPc(onPc),
    });
    const failures: unknown[] = [];
    const posted: string[] = [];
    let meet: ((url: string) => Promise<Response> | undefined) | undefined;
    const way: SandboxWay = {
        fetch: async (url, init) => {
            posted.push(url);
            return (await meet?.(url)) ?? fetch(url, init);
        },
        hostProblem: (host) => (host.startsWith("127.") ? undefined : "only this suite's own"),
        sender: async () => "Site",
        wait: async () => undefined,
    };
    const routes = createSendsRoutes(held, way);
    const list = createDownloadsListRoutes(held);
    const send = async (sources: SendSource[], to: SendTarget, by = ADA): Promise<SendJob> => {
        const { id } = await call(routes.start, { sources, to }, { context: by });
        const job = async (): Promise<SendJob | undefined> =>
            (await call(routes.list, undefined, { context: by })).sends.find((one) => one.id === id);
        await until("the send ended", async () => (await job())?.state !== "sending");
        const ended = await job();
        if (ended === undefined) {
            throw new Error("the send was never listed");
        }
        return ended;
    };
    const toB = (files = 1): SendTarget => ({
        kind: "sandbox",
        url: `http://${b.host}`,
        passes: Array.from({ length: files }, () => {
            const upload = randomUUID();
            return { upload, pass: mintDownloadPass({ mediaTickets: tickets }, upload, OWNER_REACH).pass };
        }),
    });
    return { root, theirs, a, b, send, toB, posted, failures, routes, list, onPc, meet: (with_: typeof meet) => void (meet = with_) };
};

const files = (paths: string[]): SendSource[] => [{ kind: "workspace", paths }];

describe("into another sandbox of the person's", () => {
    test("a file goes in parts, each tried again when the way drops it, and lands in its Downloads whole", async () => {
        const { root, theirs, send, toB, posted, meet } = await bench();
        const film = randomBytes(20 * 1024 * 1024);
        await writeFile(join(root, "film.mp4"), film);
        let drops = 2;
        meet((url) =>
            url.includes("offset=8388608") && drops > 0
                ? ((drops -= 1), drops === 1 ? Promise.reject(new Error("reset")) : Promise.resolve(new Response("<html>", { status: 502 })))
                : undefined,
        );
        const job = await send(files(["film.mp4"]), toB());
        expect(job).toMatchObject({
            state: "sent",
            names: ["film.mp4"],
            sentBytes: film.byteLength,
            totalBytes: film.byteLength,
            paths: ["downloads/film.mp4"],
        });
        expect((await readFile(join(theirs, "downloads/film.mp4"))).equals(film)).toBe(true);
        expect(posted).toHaveLength(5);
        const there = createDownloadsListRoutes(services({ workspace: workspacePaths(theirs), s2s: (await bench()).b.s2s, filing: withPc() }));
        expect((await call(there.list, undefined, { context: ADA })).files).toEqual([
            expect.objectContaining({
                name: "film.mp4",
                state: "here",
                path: "downloads/film.mp4",
                size: film.byteLength,
                from: { kind: "sandbox", name: "Site" },
            }),
        ]);
    });

    test("a folder goes as one ZIP, and an empty file as itself", async () => {
        const { root, theirs, send, toB } = await bench();
        await mkdir(join(root, "site"));
        await writeFile(join(root, "site/index.html"), "<h1>hi</h1>".repeat(100));
        await writeFile(join(root, "empty.txt"), "");
        const job = await send([...files(["site"]), ...files(["empty.txt"])], toB(2));
        expect(job).toMatchObject({ state: "sent", paths: ["downloads/site.zip", "downloads/empty.txt"] });
        expect((await readFile(join(theirs, "downloads/site.zip"))).includes("<h1>hi</h1>")).toBe(true);
        expect((await readFile(join(theirs, "downloads/empty.txt"))).byteLength).toBe(0);
    });

    test("one that never answers, one that takes none and one whose pass is over are each said in words", async () => {
        const { root, send, toB, meet } = await bench();
        await writeFile(join(root, "a.txt"), "a");
        meet(async () => {
            throw new Error("refused");
        });
        expect((await send(files(["a.txt"]), toB())).error).toContain("did not answer");
        meet(async () => new Response("not found", { status: 404 }));
        expect((await send(files(["a.txt"]), toB())).error).toContain("Update it");
        meet(async () => new Response("{}", { status: 401 }));
        expect((await send(files(["a.txt"]), toB())).error).toContain("no longer takes this");
    });

    test("nothing is sent to an address that is no sandbox's, of a file outside the workspace, or without a pass for each", async () => {
        const { root, routes, toB } = await bench();
        await writeFile(join(root, "a.txt"), "a");
        const start = async (sources: SendSource[], to: SendTarget) => call(routes.start, { sources, to }, { context: ADA });
        await expect(
            start(files(["a.txt"]), { kind: "sandbox", url: "http://169.254.169.254/", passes: [{ upload: randomUUID(), pass: "x" }] }),
        ).rejects.toThrow("cannot be reached");
        await expect(start(files(["../secret"]), toB())).rejects.toThrow();
        await expect(start(files(["gone.txt"]), toB())).rejects.toThrow("not there any more");
        await expect(start([...files(["a.txt"]), ...files(["a.txt"])], toB())).rejects.toThrow("a pass is needed");
    });
});

const handshake = async (a: S2sDaemon, b: S2sDaemon): Promise<string> => {
    const aToB = S2sContactSchema.parse((await a.http(OWNER_A, "POST", "/s2s/contacts", { address: b.host, note: "", grants: {} })).body).id;
    await until("b files the request", async () => (await b.s2s.contacts.list()).length === 1);
    const [asked] = await b.s2s.contacts.list();
    await b.http(OWNER_B, "POST", `/s2s/contacts/${asked?.id ?? ""}/accept`, { grants: {} });
    await until("a hears the accept", async () => (await a.s2s.contacts.get(aToB))?.state === "accepted");
    return aToB;
};
const messagesOf = async (daemon: S2sDaemon, as: string): Promise<S2sThreadMessage[]> => {
    const [thread] = await daemon.s2s.threads.list();
    return thread === undefined ? [] : S2sThreadSchema.parse((await daemon.http(as, "GET", `/s2s/threads/${thread.id}`)).body).messages;
};

describe("to a contact, as a message", () => {
    test("files past what a message holds go ahead of it, and are read there as any file of a message", async () => {
        const { root, a, b, send } = await bench();
        const contact = await handshake(a, b);
        const film = randomBytes(S2S_MESSAGE_BYTES_MAX + 3 * 1024 * 1024);
        await writeFile(join(root, "film.mp4"), film);
        await writeFile(join(root, "note.txt"), "the first cut");
        const job = await send([...files(["film.mp4"]), ...files(["note.txt"])], { kind: "contact", contact, text: "Have a look" });
        expect(job).toMatchObject({ state: "sent", names: ["film.mp4", "note.txt"] });
        await until("b has the message", async () => (await messagesOf(b, OWNER_B)).length === 1);
        const [got] = await messagesOf(b, OWNER_B);
        expect(got).toMatchObject({
            text: "Have a look",
            attachments: expect.arrayContaining([
                { name: "film.mp4", size: film.byteLength },
                { name: "note.txt", size: 13 },
            ]),
        });
        const file = async (name: string) =>
            fetch(`http://${b.host}/s2s/messages/${got?.id ?? ""}/files/${name}`, { headers: { "x-test-as": OWNER_B } });
        expect(Buffer.from(await (await file("film.mp4")).arrayBuffer()).equals(film)).toBe(true);
        expect(await (await file("note.txt")).text()).toBe("the first cut");
        // On this side the film's copy went with its delivery, and the message says so.
        await until("a's copy went", async () => (await messagesOf(a, OWNER_A))[0]?.attachments[0]?.gone === true);
        expect((await messagesOf(a, OWNER_A))[0]).toMatchObject({ delivery: { state: "sent" } });
        expect(await readdir(join(a.root, "history/s2s-large", contact)).catch(() => [])).toEqual([]);
        // A player asks for the middle of it.
        const { ticket } = (await b.http(OWNER_B, "POST", `/s2s/messages/${got?.id ?? ""}/media-ticket`, { name: "film.mp4" })).body as {
            ticket: string;
        };
        // Across the edge of two of the parts it is kept in.
        const from = 4 * 1024 * 1024 - 7;
        const range = await fetch(`http://${b.host}/s2s/media/${ticket}`, { headers: { range: `bytes=${String(from)}-${String(from + 99)}` } });
        expect([range.status, range.headers.get("content-range")]).toEqual([
            206,
            `bytes ${String(from)}-${String(from + 99)}/${String(film.byteLength)}`,
        ]);
        expect(Buffer.from(await range.arrayBuffer()).equals(film.subarray(from, from + 100))).toBe(true);
    });

    test("one cut off goes on from where it was, sending no part twice that arrived", async () => {
        const { root, a, b, send } = await bench();
        const contact = await handshake(a, b);
        await writeFile(join(root, "film.mp4"), randomBytes(18 * 1024 * 1024));
        let calls = 0;
        a.intercept = (url) => (url.includes("/s2s/call") && (calls += 1) === 4 ? new Response("gone", { status: 503 }) : undefined);
        await send(files(["film.mp4"]), { kind: "contact", contact, text: "" });
        await until("the first try stopped", async () => (await a.s2s.outbox.list())[0]?.attempts === 1);
        await a.s2s.outbox.kickContact(contact);
        await until("b has the message", async () => (await messagesOf(b, OWNER_B)).length === 1, 20_000);
        // Asking how much is there, five parts, the one that was refused, and asking again.
        expect(calls).toBeLessThanOrEqual(9);
    });

    test("a sandbox from before large files says to update it, in its message's own thread", async () => {
        const { root, a, b, send } = await bench();
        const contact = await handshake(a, b);
        await writeFile(join(root, "film.mp4"), randomBytes(11 * 1024 * 1024));
        a.intercept = (url) =>
            url.includes("/s2s/call") ? Response.json({ error: "it knows no message.part", code: "unknown_kind" }, { status: 400 }) : undefined;
        await send(files(["film.mp4"]), { kind: "contact", contact, text: "" });
        await until("it was not delivered", async () => (await messagesOf(a, OWNER_A))[0]?.delivery?.reason !== undefined);
        expect((await messagesOf(a, OWNER_A))[0]?.delivery?.reason).toContain("updat");
    });

    test("only whoever may use the contact sends to it", async () => {
        const { root, a, b, routes } = await bench();
        const contact = await handshake(a, b);
        await writeFile(join(root, "a.txt"), "a");
        await expect(
            call(
                routes.start,
                { sources: files(["a.txt"]), to: { kind: "contact", contact, text: "" } },
                { context: context({ email: VIC, tier: "viewer" }) },
            ),
        ).rejects.toThrow("no contact");
    });
});

describe("into this sandbox's Downloads", () => {
    test("a contact's file is listed from its message, and once put there from the folder alone", async () => {
        const { root, a, b, send, list } = await bench();
        await handshake(a, b);
        const [bToA] = await b.s2s.contacts.list();
        await b.http(OWNER_B, "POST", "/s2s/messages", {
            to: bToA?.id,
            text: "The plan",
            files: [{ name: "plan.pdf", data: Buffer.from("plan").toString("base64") }],
        });
        await until("a has it", async () => (await a.s2s.threads.list()).length === 1);
        const listed = async (by = ADA) => (await call(list.list, undefined, { context: by })).files;
        const [file] = await listed();
        expect(file).toMatchObject({ name: "plan.pdf", size: 4, from: { kind: "contact", name: "b" }, message: expect.any(String) });
        expect(file?.path).toBeUndefined();
        // Another member of this sandbox reads no message of that contact.
        expect(await listed(context({ email: VIC, tier: "viewer" }))).toEqual([]);
        await mkdir(join(root, "downloads"));
        await writeFile(join(root, "downloads/plan.pdf"), "mine");
        expect(await send([{ kind: "message", message: file?.message ?? "", name: "plan.pdf" }], { kind: "here" })).toMatchObject({
            state: "sent",
            paths: ["downloads/plan (1).pdf"],
        });
        expect((await listed()).map(({ name, from }) => [name, from?.kind])).toEqual([
            ["plan (1).pdf", "contact"],
            ["plan.pdf", undefined],
        ]);
    });

    test("a member kept to other folders neither sees it nor puts anything there, nor what the PC has", async () => {
        const { root, routes, list, onPc } = await bench();
        onPc.push({ id: "pc:7/rent.pdf", name: "rent.pdf", at: 7, size: 4, from: { kind: "web", host: "lettings.test" }, file: "/pc/rent.pdf" });
        await mkdir(join(root, "downloads"));
        await writeFile(join(root, "downloads/plan.pdf"), "mine");
        await writeFile(join(root, "a.txt"), "a");
        const fenced = context({ email: VIC, tier: "writer", areas: ["finance"] });
        expect((await call(list.list, undefined, { context: fenced })).files).toEqual([]);
        expect((await call(list.list, undefined, { context: ADA })).files.map(({ name, path, onPc: its }) => [name, path, its])).toEqual([
            ["plan.pdf", "downloads/plan.pdf", undefined],
            ["rent.pdf", undefined, true],
        ]);
        await expect(call(routes.start, { sources: files(["downloads/plan.pdf"]), to: { kind: "here" } }, { context: fenced })).rejects.toThrow(
            "outside your access",
        );
    });
});

test("a file on a connected computer is put here for a person with Full access alone, and a computer that goes quiet half way is said to have", async () => {
    const { root, send, routes, list } = await bench();
    expect(await send([{ kind: "computer", computer: "ada-laptop", path: "C:\\Users\\ada\\plan.txt" }], { kind: "here" })).toMatchObject({
        state: "sent",
        paths: ["downloads/plan.txt"],
    });
    expect(await readFile(join(root, "downloads/plan.txt"), "utf8")).toBe("the plan");
    expect((await call(list.list, undefined, { context: ADA })).files).toMatchObject([
        { name: "plan.txt", from: { kind: "computer", name: "ada-laptop" } },
    ]);
    expect(await send([{ kind: "computer", computer: "ada-laptop", path: "C:\\Users\\ada\\quiet.txt" }], { kind: "here" })).toMatchObject({
        state: "failed",
        error: "ada-laptop stopped answering before quiet.txt was all here.",
    });
    expect((await readdir(join(root, "downloads"))).toSorted()).toEqual([".gitignore", "plan.txt"]);
    const writer = context({ email: VIC, tier: "writer" });
    await expect(
        call(
            routes.start,
            { sources: [{ kind: "computer", computer: "ada-laptop", path: "/etc/hosts" }], to: { kind: "here" } },
            { context: writer },
        ),
    ).rejects.toThrow("Full access");
});

test("a file picked on the computer is put here in parts for one send, and gone after it", async () => {
    const { root, a, b, send, routes } = await bench();
    const contact = await handshake(a, b);
    const app = new Hono<AppEnv>().post("/sends/upload", sendUploadRoute({ workspace: workspacePaths(root) }));
    const upload = randomUUID();
    const put = async (offset: number, body: string, total = 11): Promise<unknown> =>
        (await app.request(`/sends/upload?upload=${upload}&offset=${String(offset)}&total=${String(total)}`, { method: "POST", body })).json();
    expect(await put(6, "words")).toMatchObject({ error: expect.stringContaining("Send it again") });
    expect(await put(0, "first ")).toEqual({ held: 6 });
    expect(await put(6, "words")).toEqual({ held: 11 });
    expect(await send([{ kind: "upload", upload, name: "note.txt" }], { kind: "contact", contact, text: "" })).toMatchObject({ state: "sent" });
    await until("b has it", async () => (await messagesOf(b, OWNER_B)).length === 1);
    expect((await messagesOf(b, OWNER_B))[0]?.attachments).toEqual([{ name: "note.txt", size: 11 }]);
    expect(await readdir(join(root, ".intentic/local/browser/sends.staged"))).toEqual([]);
    await expect(
        call(routes.start, { sources: [{ kind: "upload", upload, name: "note.txt" }], to: { kind: "contact", contact, text: "" } }, { context: ADA }),
    ).rejects.toThrow("Pick it again");
});
