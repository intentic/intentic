import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WEBEXT_MEDIA_NAME_HEADER, webextDownloadUrl } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { type WebExtDownloadAnswer, WebExtDownloadAnswerSchema } from "@intentic/sandbox-contract/schemas/webext";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import type { Services } from "../composition.js";
import { mintDownloadPass } from "./download-pass.js";
import { createWebExtDownloadRoute } from "./webext.routes.js";
import { OWNER_REACH } from "../auth/actor.js";

// POST /system/webext/download: a file of the person's downloads, sent here from Intentic Browser in parts, on that
// browser's enrollment token.

const UPLOAD = "0b1c2d3e-0000-4000-8000-000000000001";
let root = "";
let writes = 0;
let tickets = createMediaTickets();
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "webext-download-"));
    writes = 0;
    tickets = createMediaTickets();
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

interface Part {
    readonly offset?: number;
    readonly total?: number;
    readonly name?: string;
    readonly upload?: string;
    readonly token?: string;
}

const send = async (body: string, { offset = 0, total = body.length, name = "plan.pdf", upload = UPLOAD, token = "iwx_mine" }: Part = {}): Promise<{ status: number; answer: WebExtDownloadAnswer | undefined }> => {
    const app = new Hono();
    app.post(
        "/system/webext/download",
        createWebExtDownloadRoute({
            webexts: unstubbed<Services["webexts"]>("webexts", { verify: async (held) => (held === "iwx_mine" ? { kind: "enrolled", id: "browser", card: "browser" } : { kind: "unknown" }) }),
            workspace: unstubbed<Services["workspace"]>("workspace", { root }),
            logger: unstubbed<Services["logger"]>("logger", { info: () => undefined }),
            mediaTickets: tickets,
            history: unstubbed<Services["history"]>("history", { notifyUserWrite: () => void (writes += 1) }),
        }),
    );
    const response = await app.request(webextDownloadUrl("http://sandbox.test/", { upload, offset, total }), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, [WEBEXT_MEDIA_NAME_HEADER]: encodeURIComponent(name) },
        body,
    });
    return { status: response.status, answer: WebExtDownloadAnswerSchema.safeParse(await response.json()).data };
};
const inDownloads = (name: string): Promise<string> => readFile(join(root, "downloads", name), "utf8");
const waiting = (): Promise<string[]> => readdir(join(root, ".intentic/local/browser/sent.incoming"));

describe("a download sent here", () => {
    test("lands whole in the workspace's downloads, however many parts it came in", async () => {
        expect(await send("first ", { total: 11 })).toEqual({ status: 200, answer: { ok: true } });
        expect(await readdir(root)).toEqual([".intentic"]);
        // The way broke in the middle of this one, so it comes again.
        await send("wo", { offset: 6, total: 11 });
        expect(await send("words", { offset: 6, total: 11 })).toEqual({ status: 200, answer: { ok: true, path: "downloads/plan.pdf" } });
        expect(await inDownloads("plan.pdf")).toBe("first words");
        expect([await waiting(), writes]).toEqual([[], 1]);
    });

    test("replaces nothing, is named as one file however it is spelled, and may be empty", async () => {
        await mkdir(join(root, "downloads"));
        await writeFile(join(root, "downloads/plan.pdf"), "mine");
        expect((await send("theirs")).answer).toEqual({ ok: true, path: "downloads/plan (1).pdf" });
        expect(await inDownloads("plan.pdf")).toBe("mine");
        expect((await send("x", { name: "../../.bashrc" })).answer).toEqual({ ok: true, path: "downloads/_.._.bashrc" });
        expect((await send("", { name: "żółć.txt" })).answer).toEqual({ ok: true, path: "downloads/żółć.txt" });
    });

    test("is refused in words where a part is missing, too much came, or it is too large", async () => {
        expect(await send("words", { offset: 6, total: 11 })).toMatchObject({ status: 409, answer: { ok: false, message: expect.stringContaining("Send it again") } });
        expect(await send("much more", { total: 4 })).toMatchObject({ status: 409, answer: { ok: false } });
        expect(await waiting()).toEqual([]);
        expect(await send("x", { total: 10 ** 14 })).toMatchObject({ status: 413, answer: { ok: false } });
        expect(await send("x", { upload: "../../etc" })).toMatchObject({ status: 400 });
        expect(await send("x", { offset: 2, total: 1 })).toMatchObject({ status: 400 });
    });

    test("comes from no browser this sandbox does not know", async () => {
        expect((await send("x", { token: "iwx_other" })).status).toBe(401);
        expect(await readdir(root)).toEqual([]);
    });

    test("comes on a pass of the person's own, for that one file and as long as they are one of its people", async () => {
        const { pass } = mintDownloadPass({ mediaTickets: tickets }, UPLOAD, OWNER_REACH);
        const other = UPLOAD.replace(/1$/u, "2");
        expect((await send("words", { token: pass, upload: other })).status).toBe(401);
        expect((await send("first ", { token: pass, total: 11 })).answer).toEqual({ ok: true });
        expect((await send("words", { token: pass, offset: 6, total: 11 })).answer).toEqual({ ok: true, path: "downloads/plan.pdf" });
        tickets.revoke();
        expect((await send("words", { token: pass })).status).toBe(401);
        expect((await send("words", { token: pass.slice(4) })).status).toBe(401);
    });

    test("that stopped half-way is not kept for ever", async () => {
        await send("first ", { total: 11 });
        const old = new Date(Date.now() - 25 * 60 * 60_000);
        await utimes(join(root, ".intentic/local/browser/sent.incoming", UPLOAD), old, old);
        await send("whole", { upload: UPLOAD.replace(/1$/u, "2") });
        expect(await waiting()).toEqual([]);
    });
});
