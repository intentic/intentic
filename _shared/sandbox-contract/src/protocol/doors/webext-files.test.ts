import { createServer, type Server } from "node:http";
import { collectFromSandbox, type PairedAt, saveToSandbox } from "./webext-files.js";
import { WEBEXT_MEDIA_NAME_HEADER } from "./webext-links.js";

// A sandbox's two file doors, each answering what the test says, over the real protocol.
let server: Server;
let sandbox: PairedAt;
let asked: { readonly path: string; readonly headers: NodeJS.Dict<string | string[]>; readonly body: Buffer }[] = [];
let answer: { readonly status: number; readonly headers?: Record<string, string>; readonly body: string | Buffer };

beforeAll(async () => {
    server = createServer(async (request, response) => {
        const body = Buffer.concat(await request.toArray());
        asked.push({ path: request.url ?? "", headers: request.headers, body });
        response.writeHead(answer.status, answer.headers).end(answer.body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = server.address();
    sandbox = { url: `http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`, token: "a-token" };
});
afterAll(() => {
    server.close();
});

const said = (status: number, body: string | Buffer, headers?: Record<string, string>): void => {
    asked = [];
    answer = { status, body, ...(headers === undefined ? {} : { headers }) };
};

const picture = { data: new Uint8Array([1, 2, 3]), mimeType: "image/png", name: "a cat é", source: "a.test" };

describe("a file put into the sandbox", () => {
    it("goes on the browser's own token, with its type, its name and where it came from", async () => {
        said(200, JSON.stringify({ ok: true, path: "/work/media/a.png", bytes: 3, mimeType: "image/png" }));
        expect(await saveToSandbox(sandbox, picture)).toEqual({ ok: true, path: "/work/media/a.png", bytes: 3, mimeType: "image/png" });
        const [{ path, headers, body } = { path: "", headers: {}, body: Buffer.of() }] = asked;
        expect([path, headers["authorization"], headers["content-type"], [...body]]).toEqual([
            "/system/webext/media",
            "Bearer a-token",
            "image/png",
            [1, 2, 3],
        ]);
        expect(headers[WEBEXT_MEDIA_NAME_HEADER]).toBe(encodeURIComponent("a cat é"));
    });

    it("comes back refused in the sandbox's words, or in this browser's where it has none", async () => {
        said(413, JSON.stringify({ ok: false, message: "That is too large." }));
        expect(await saveToSandbox(sandbox, picture)).toEqual({ ok: false, message: "That is too large." });
        said(502, "<html>");
        expect(await saveToSandbox(sandbox, picture)).toEqual({
            ok: false,
            message: "The sandbox did not take the file (502), so nothing was saved.",
        });
        const nowhere = { ...sandbox, url: "http://127.0.0.1:1" };
        expect(await saveToSandbox(nowhere, picture)).toMatchObject({ ok: false, message: expect.stringContaining("could not reach the sandbox") });
    });
});

describe("a sandbox file collected for its ticket", () => {
    it("comes with its name and type", async () => {
        said(200, Buffer.from("hello"), { "content-type": "text/plain", [WEBEXT_MEDIA_NAME_HEADER]: encodeURIComponent("notes é.txt") });
        const got = await collectFromSandbox(sandbox, "t1");
        expect(JSON.parse(asked[0]?.body.toString() ?? "")).toEqual({ ticket: "t1" });
        expect(got).toMatchObject({ ok: true, file: { mimeType: "text/plain", name: "notes é.txt" } });
        expect(got.ok && new TextDecoder().decode(got.file.data)).toBe("hello");
    });

    it("is refused where the ticket is spent", async () => {
        said(410, JSON.stringify({ ok: false, message: "That ticket was used." }));
        expect(await collectFromSandbox(sandbox, "t1")).toEqual({ ok: false, message: "That ticket was used." });
        said(500, "");
        expect(await collectFromSandbox(sandbox, "t1")).toMatchObject({ ok: false, message: expect.stringContaining("(500)") });
    });
});
