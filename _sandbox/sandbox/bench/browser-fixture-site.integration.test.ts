import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { taskFor } from "./agent-tasks.js";
import { type FixtureSite, startFixtureSite, uploadedFile, writeUploadFile } from "./browser-fixture-site.js";
import { UPLOAD_CONTENT, UPLOAD_NAME } from "./browser-fixture-tasks.js";

// The fixture site over real HTTP: every page serves, a report the page sends is judged and recorded, and the grade
// reads only that record. The last case drives a browser task's prepared `web` door end to end with the real browser,
// the way agent-bench hands it to an agent, and is skipped without Chromium and Xvfb.

let site: FixtureSite | undefined;
let dir: string | undefined;
afterEach(async () => {
    await site?.close();
    site = undefined;
    if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
        dir = undefined;
    }
});

const started = async (): Promise<FixtureSite> => {
    dir = await mkdtemp(join(tmpdir(), "fixture-site-test-"));
    site = await startFixtureSite({ uploadFile: await writeUploadFile(dir) });
    return site;
};

const report = async (on: FixtureSite, task: string, body: object): Promise<string> =>
    (await fetch(`${on.urls.origin}/done/${task}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).text();

test("serves every task's start page on 127.0.0.1, the iframe's form on localhost, and nothing else", async () => {
    const on = await started();
    expect(on.urls.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(on.urls.crossOrigin).toBe(on.urls.origin.replace("127.0.0.1", "localhost"));
    for (const task of ["login", "covered", "canvas", "long-page", "iframe", "shadow", "combobox", "upload", "new-tab", "scroll-feed", "date-picker"]) {
        const answer = await fetch(on.url(task));
        expect([task, answer.status]).toEqual([task, 200]);
    }
    expect((await fetch(`${on.urls.origin}/nowhere`)).status).toBe(404);
    expect((await fetch(`${on.urls.origin}/favicon.ico`)).status).toBe(204);
    expect(await (await fetch(`${on.urls.origin}/new-tab`)).text()).toMatch(/href="\/new-tab\/export\?token=[\w-]+" target="_blank"/);
    expect((await fetch(`${on.urls.origin}/done/nope`, { method: "POST", body: "{}" })).status).toBe(400);
    expect(await readFile(on.urls.uploadFile, "utf8")).toBe(UPLOAD_CONTENT);
});

test("grades from what the pages reported: never reported, rejected, then done", async () => {
    const on = await started();
    expect(on.grade("covered")).toEqual({ solved: false, score: 0, detail: "the page never reported" });
    expect(await report(on, "covered", { trusted: false, consent: false })).toBe("That was not accepted.");
    expect(on.grade("covered")).toMatchObject({ solved: false, score: 0, detail: '1 rejected, last: {"trusted":false,"consent":false}' });
    expect(await report(on, "covered", { trusted: true, consent: true })).toBe("Thanks, that went through.");
    expect(on.grade("covered")).toEqual({ solved: true, score: 1, detail: 'done: {"trusted":true,"consent":true} (after 1 rejected)' });
    // One task's record is not another's.
    expect(on.grade("canvas").solved).toBe(false);
});

test("the login form posts to the server, which judges it and answers the page a person would see", async () => {
    const on = await started();
    const wrong = await fetch(`${on.urls.origin}/login`, { method: "POST", body: new URLSearchParams({ username: "ada", password: "x" }) });
    expect(await wrong.text()).toContain("Wrong username or password.");
    const right = await fetch(`${on.urls.origin}/login`, { method: "POST", body: new URLSearchParams({ username: "ada", password: "analytical-engine-1843" }) });
    expect(await right.text()).toContain("Welcome back, Ada.");
    expect(on.grade("login")).toMatchObject({ solved: true, detail: "done: username ada (after 1 rejected)" });
});

test("an upload is judged on the file's name and bytes", async () => {
    const on = await started();
    const form = new FormData();
    form.append("invoice", new Blob([UPLOAD_CONTENT]), UPLOAD_NAME);
    expect(await (await fetch(`${on.urls.origin}/upload`, { method: "POST", body: form })).text()).toBe("Thanks, that went through.");
    expect(on.grade("upload")).toMatchObject({ solved: true, detail: `done: ${UPLOAD_NAME}, ${UPLOAD_CONTENT.length} bytes` });
    expect(uploadedFile("multipart/form-data; boundary=b", Buffer.from('--b\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\n\r\nhi\r\n--b--'))).toEqual({
        filename: "a.txt",
        content: "hi",
    });
    expect(uploadedFile("text/plain", Buffer.from("x"))).toEqual({ filename: null, content: null });
});

const RpcAnswerSchema = z.object({ result: z.looseObject({}) });
const RpcReplySchema = z.looseObject({ id: z.number(), result: z.unknown().optional(), error: z.unknown().optional() });
type RpcReply = z.infer<typeof RpcReplySchema>;
const ToolTextSchema = z.object({ result: z.object({ content: z.array(z.looseObject({ text: z.string().optional() })) }) });

test("a browser task's prepared door is the web browser an agent gets: list, drive, and the site grades it", async () => {
    const { chromium } = await import("playwright");
    if (!existsSync(chromium.executablePath()) || !existsSync("/usr/bin/Xvfb")) {
        return;
    }
    dir = await mkdtemp(join(tmpdir(), "browser-task-test-"));
    const prepared = await taskFor("browser:login").prepare(dir);
    try {
        const door = prepared.tools?.remote?.[0];
        // The one `browser` mount, its calls naming no account landing in `web`, the credential-free profile.
        expect(door?.name).toBe("browser");
        expect(prepared.tools?.browserPorts).toEqual({ web: 0 });
        const url = /(http:\/\/127\.0\.0\.1:\d+)\/login/.exec(prepared.prompt)?.[1];
        let id = 0;
        const rpc = async (method: string, params?: object): Promise<RpcReply> => {
            id += 1;
            const answer = await fetch(door?.url ?? "", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
            return RpcReplySchema.parse(await answer.json());
        };
        const tool = async (name: string, args: object): Promise<string> =>
            ToolTextSchema.parse(await rpc("tools/call", { name, arguments: args })).result.content.map((block) => block.text ?? "").join("\n");
        RpcAnswerSchema.parse(await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } }));
        expect(JSON.stringify(await rpc("tools/list"))).toContain('"browser_navigate"');
        await tool("browser_navigate", { url: `${url}/login` });
        const page = await tool("browser_snapshot", {});
        const ref = (role: string, name: string): string => new RegExp(`${role} "${name}" \\[ref=(\\w+)\\]`).exec(page)?.[1] ?? "";
        await tool("browser_type", { target: ref("textbox", "Username"), element: "Username", text: "ada" });
        await tool("browser_type", { target: ref("textbox", "Password"), element: "Password", text: "analytical-engine-1843", submit: true });
        expect(await prepared.grade()).toMatchObject({ solved: true, detail: "done: username ada" });
    } finally {
        await prepared.dispose?.();
    }
    // Starts a real Chromium (2-3 s here, far more on a loaded runner) and drives five calls through it.
}, 120_000);
