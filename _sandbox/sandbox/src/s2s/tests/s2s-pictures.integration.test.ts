import { randomBytes } from "node:crypto";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import { S2sThreadSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { WorkspaceMediaTicketSchema } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import sharp from "sharp";
import type { Caller } from "../../auth/auth.js";
import { attachmentsOf, type StoredFile } from "../messages/threads-store.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// WHAT A CONVERSATION LOADS OF THE FILES IN IT, over HTTP from one daemon: a picture at the size it is drawn, in the
// encoding its reader decodes; the file whole, kept by the browser that has it; and a recording played in ranges under a
// pass of its own. Each only for whoever is shown the message.

const OWNER = "owner@here.test";
const ADA = "ada@acme.test";
const VISITOR = "visitor@acme.test";
const NOW = 1_800_000_000_000;

let open: S2sDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const CLIP = randomBytes(4096);
const holding = async () => {
    const daemon = await s2sDaemon("here", {
        roster: {
            [OWNER]: { email: OWNER, tier: "owner" },
            [VISITOR]: { email: VISITOR, tier: "viewer" } satisfies Caller,
        },
    });
    open.push(daemon);
    const poster = await sharp(randomBytes(1800 * 1200 * 3), { raw: { width: 1800, height: 1200, channels: 3 } })
        .png()
        .toBuffer();
    const files: StoredFile[] = [
        { name: "poster.png", bytes: poster },
        { name: "clip.mp4", bytes: CLIP },
        { name: "page.html", bytes: Buffer.from("<script>alert(1)</script>") },
    ];
    const id = uuidv7(NOW);
    // Sent from here to a contact since removed, whose thread is a maintainer's to read.
    const filed = await daemon.s2s.threads.file({ contact: "c-gone" }, { id, direction: "out", kind: "message", text: "the poster", attachments: attachmentsOf(files), sentAt: NOW, read: true }, files);
    const get = async (path: string, headers: Record<string, string> = {}, as = OWNER) => fetch(`http://${daemon.host}${path}`, { headers: { "x-test-as": as, ...headers } });
    return { daemon, id, thread: filed.kind === "filed" ? filed.thread : "", poster, get };
};

test("a thread lists the box of each picture in it soon after it is filed, and says so once", async () => {
    const { daemon, thread, get } = await holding();
    const attachments = async () => S2sThreadSchema.parse(await (await get(`/s2s/threads/${thread}`)).json()).messages[0]?.attachments;
    await until("the poster's look", async () => (await attachments())?.[0]?.frame !== undefined);
    expect(await attachments()).toMatchObject([{ name: "poster.png", frame: { width: 1800, height: 1200 } }, { name: "clip.mp4" }, { name: "page.html" }]);
    // Its filing, and its looks.
    await until("the second word", () => daemon.changes === 2);
});

test("a picture comes in the encoding its reader names, and is answered with nothing once the reader has it", async () => {
    const { id, get, poster } = await holding();
    const path = `/s2s/messages/${id}/pictures/poster.png`;
    const avif = await get(path, { accept: "image/avif,image/webp" });
    expect([avif.status, avif.headers.get("content-type"), avif.headers.get("vary")]).toEqual([200, "image/avif", "Accept"]);
    expect(avif.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const webp = await get(path, { accept: "image/webp" });
    expect(webp.headers.get("content-type")).toBe("image/webp");
    const drawn = Buffer.from(await webp.arrayBuffer());
    const { width, height } = await sharp(drawn).metadata();
    expect([width, height]).toEqual([1152, 768]);
    expect(drawn.byteLength).toBeLessThan(poster.byteLength);
    expect(webp.headers.get("content-length")).toBe(String(drawn.byteLength));

    const etag = webp.headers.get("etag") ?? "";
    expect(etag).not.toBe(avif.headers.get("etag"));
    expect((await get(path, { accept: "image/webp", "if-none-match": etag })).status).toBe(304);

    // A file there is nothing smaller to draw of says so; one the message does not carry is not there.
    expect((await get(`/s2s/messages/${id}/pictures/page.html`)).status).toBe(415);
    expect((await get(`/s2s/messages/${id}/pictures/other.png`)).status).toBe(404);
});

test("a file comes whole as plain bytes, and is kept by the browser that has it", async () => {
    const { id, get } = await holding();
    const file = await get(`/s2s/messages/${id}/files/page.html`);
    expect([file.status, file.headers.get("content-type"), file.headers.get("content-disposition")]).toEqual([200, "application/octet-stream", "attachment; filename*=UTF-8''page.html"]);
    expect(await file.text()).toBe("<script>alert(1)</script>");
    expect((await get(`/s2s/messages/${id}/files/page.html`, { "if-none-match": file.headers.get("etag") ?? "" })).status).toBe(304);
});

test("a recording is played in ranges, and any file saved, under a pass for that file alone", async () => {
    const { daemon, id, get } = await holding();
    const ask = async (name: string, as = OWNER) => daemon.http(as, "POST", `/s2s/messages/${id}/media-ticket`, { name });
    const minted = await ask("clip.mp4");
    const { ticket } = WorkspaceMediaTicketSchema.parse(minted.body);
    // An element sends no word of who asks: the pass is all it has.
    const play = async (headers: Record<string, string> = {}, pass = ticket) => fetch(`http://${daemon.host}/s2s/media/${pass}`, { headers });

    const whole = await play();
    expect([whole.status, whole.headers.get("content-type"), whole.headers.get("accept-ranges"), whole.headers.get("x-content-type-options")]).toEqual([200, "video/mp4", "bytes", "nosniff"]);
    expect(Buffer.from(await whole.arrayBuffer()).equals(CLIP)).toBe(true);
    const part = await play({ range: "bytes=1000-1999" });
    expect([part.status, part.headers.get("content-range"), part.headers.get("content-length")]).toEqual([206, "bytes 1000-1999/4096", "1000"]);
    expect(Buffer.from(await part.arrayBuffer()).equals(CLIP.subarray(1000, 2000))).toBe(true);
    const past = await play({ range: "bytes=9000-" });
    expect([past.status, past.headers.get("content-range")]).toEqual([416, "bytes */4096"]);

    expect((await play({}, "not-a-pass")).status).toBe(401);
    const saved = await fetch(`http://${daemon.host}/s2s/media/${ticket}?download=1`);
    expect([saved.headers.get("content-type"), saved.headers.get("content-disposition")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''clip.mp4"]);
    // What no player plays is only ever saved: a page served under its own type would run in this sandbox's address.
    const page = await play({}, WorkspaceMediaTicketSchema.parse((await ask("page.html")).body).ticket);
    expect([page.status, page.headers.get("content-type"), page.headers.get("content-disposition")]).toEqual([200, "application/octet-stream", "attachment; filename*=UTF-8''page.html"]);
    expect((await ask("missing.mp4")).status).toBe(404);
    expect((await get(`/s2s/messages/${id}/files/clip.mp4`)).status).toBe(200);
});

test("none of it is there for somebody the message is not shown to, even one who knows its id and has its tag", async () => {
    const { daemon, id, get } = await holding();
    const { headers } = await get(`/s2s/messages/${id}/files/poster.png`);
    const kept = { "if-none-match": headers.get("etag") ?? "" };
    for (const as of [VISITOR, ADA]) {
        expect((await get(`/s2s/messages/${id}/files/poster.png`, kept, as)).status).toBe(404);
        expect((await get(`/s2s/messages/${id}/pictures/poster.png`, {}, as)).status).toBe(404);
        expect((await daemon.http(as, "POST", `/s2s/messages/${id}/media-ticket`, { name: "clip.mp4" })).status).toBe(404);
    }
});
