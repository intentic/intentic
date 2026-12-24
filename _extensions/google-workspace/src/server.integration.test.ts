import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolCard } from "@intentic/extension-api";
import { type FakeExtension, fakeExtensionApi, projectedOutsideSubset } from "@intentic/extension-api/testing";
import { activateServer } from "./server.js";

// `gw` as an agent runs it: a process of its own with no credential in its environment, calling the backend through a
// door that stands in for the daemon's `POST /tools/<card>`. The backend runs here, on the SDK's fake daemon, which
// refuses any route the manifest does not declare, and Google is this process's stubbed fetch.

// SAFETY: this extension's own manifest, which the daemon's schema parses; the fields read are named here.
const manifest = JSON.parse(await readFile(new URL("../intentic-extension.json", import.meta.url), "utf8")) as {
    readonly publisher: string;
    readonly name: string;
    readonly permissions: { readonly daemon: readonly string[] };
    readonly contributes: {
        readonly capabilities: readonly {
            readonly env: Readonly<Record<string, string>>;
            readonly fields: readonly { readonly key: string; readonly secret?: boolean }[];
            readonly commandActions: readonly { readonly action: string; readonly gatedBy?: string }[];
        }[];
    };
};

const CARD: ToolCard = {
    id: "work-gmail",
    config: { mode: "user", email: "ana@example.com", access: "write", clientId: "own-client", clientSecret: "own-secret", refreshToken: "refresh-1" },
};

type Verdict = { verdict: "allow" } | { verdict: "deny"; reason: string } | { verdict: "hold"; reason: string; approvalId?: string };

interface DaemonCall {
    readonly path: string;
    readonly body: { readonly action?: string; readonly channel?: string; readonly conversationId?: string; readonly outcome?: string; readonly hold?: { readonly summary: string; readonly details: string; readonly digest: string } } | undefined;
}

interface GoogleCall {
    readonly method: string;
    readonly url: URL;
    readonly body: string;
    readonly headers: Headers;
}

// What the stood-in daemon and Google answer, set by each test.
const world: { verdict: Verdict; card: ToolCard; answer: (call: GoogleCall) => Response | undefined } = { verdict: { verdict: "allow" }, card: CARD, answer: () => undefined };
let daemon: DaemonCall[] = [];
let google: GoogleCall[] = [];
let extension: FakeExtension;
let door: Server;
let cwd = "";
const realFetch = globalThis.fetch;

const googleFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (!url.hostname.endsWith("googleapis.com")) {
        return await realFetch(input, init);
    }
    const body = init?.body === undefined || init.body === null ? "" : await new Response(init.body).text();
    if (url.hostname === "oauth2.googleapis.com") {
        const grant = new URLSearchParams(body);
        return Response.json({ access_token: `at-${grant.get("refresh_token")}`, expires_in: 3600, refresh_token: "refresh-2", scope: "mail" });
    }
    const call = { method: init?.method ?? "GET", url, body, headers: new Headers(init?.headers) };
    google.push(call);
    return world.answer(call) ?? Response.json({ error: { message: `unexpected ${call.method} ${url.pathname}` } }, { status: 400 });
};

// Installed for the whole file, so no test's leftovers ever reach the real Google.
beforeAll(() => {
    // SAFETY: the stub takes and answers what fetch does; Bun's fetch carries extras nothing here reads.
    globalThis.fetch = googleFetch as typeof fetch;
});
afterAll(() => {
    globalThis.fetch = realFetch;
});

beforeEach(async () => {
    world.verdict = { verdict: "allow" };
    world.card = CARD;
    world.answer = () => undefined;
    daemon = [];
    google = [];
    cwd = await mkdtemp(join(tmpdir(), "gw-shell-"));
    await writeFile(join(cwd, "agent.token"), "agent-token\n");
    extension = await fakeExtensionApi({
        manifest: { publisher: manifest.publisher, name: manifest.name, permissions: manifest.permissions },
        daemon: async (request) => {
            const { pathname } = new URL(request.url);
            // SAFETY: the backend's own typed calls, whose inputs carry these fields.
            daemon.push({ path: pathname, body: request.method === "GET" ? undefined : ((await request.json()) as DaemonCall["body"]) });
            if (pathname === "/capabilities/work-gmail/outward-action") {
                return Response.json(world.verdict);
            }
            if (pathname === "/capabilities/work-gmail/connection") {
                return Response.json({ id: "work-gmail", kind: "cli", config: world.card.config });
            }
            return Response.json({ ok: true });
        },
    });
    await extension.activate({ activateServer });
    door = createServer((request, response) => {
        // The sandbox looks at every port something starts to listen on: only `gw`'s own call is answered.
        if (request.method !== "POST" || request.url !== "/tools/work_gmail") {
            response.writeHead(404).end();
            return;
        }
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", async () => {
            // SAFETY: the JSON-RPC call `callCardTool` writes.
            const { params } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { params: { name: string; arguments: Record<string, unknown> } };
            const result = await Promise.resolve()
                .then(() => extension.callTool(params.name, params.arguments, world.card, { conversationId: String(request.headers["x-intentic-conversation"]) }))
                .then(
                    (text) => ({ content: [{ type: "text", text: String(text) }] }),
                    (error: Error) => ({ content: [{ type: "text", text: error.message }], isError: true }),
                );
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
        });
    });
    await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
    await new Promise((resolve) => door.close(resolve));
    await extension.deactivate();
    await extension.dispose();
    await rm(cwd, { recursive: true, force: true });
});

interface Ran {
    readonly exitCode: number;
    readonly output: string;
}

const gw = async (...args: string[]): Promise<Ran> => {
    const child = Bun.spawn([process.execPath, "--conditions=@intentic/src", new URL("cli.ts", import.meta.url).pathname, ...args], {
        cwd,
        env: {
            PATH: process.env["PATH"],
            GOOGLE_MODE_WORK_GMAIL: "user",
            GOOGLE_EMAIL_WORK_GMAIL: "ana@example.com",
            GOOGLE_ACCESS_WORK_GMAIL: "write",
            INTENTIC_AGENT_TOKEN_PATH: join(cwd, "agent.token"),
            INTENTIC_TURN_OWNER: "conv-1",
            // SAFETY: a TCP server's address is an AddressInfo.
            SANDBOX_PORT: String((door.address() as AddressInfo).port),
        },
        stdout: "pipe",
        stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await new Response(child.stderr).text()).toBe("");
    return { exitCode: await child.exited, output };
};

// Drive taking an upload: a POST opens it and answers where the bytes go, a PUT there makes the file.
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?upload_id=u1";
const receiving =
    (made: Readonly<Record<string, string>>) =>
    ({ method, url }: GoogleCall): Response | undefined =>
        method === "POST" ? new Response(null, { status: 200, headers: { location: UPLOAD } }) : method === "PUT" && url.href === UPLOAD ? Response.json(made) : undefined;

const listed = (dir: string): Promise<string[]> => readdir(join(extension.api.stateDir, dir)).catch(() => []);
const asked = (): DaemonCall | undefined => daemon.find((call) => call.path.endsWith("/outward-action"));
const yes = (digest: string) => ({ id: "google-1", digest, summary: "", details: "", approvedAt: 1, actionRules: {} });

test("a send goes out with the card's sign-in and its files, and is recorded for the conversation", async () => {
    world.answer = ({ method, url }) => (method === "POST" && url.pathname.endsWith("/messages/send") ? Response.json({ id: "sent-1" }) : undefined);
    await writeFile(join(cwd, "body.txt"), "Dzień dobry\nline two");
    await writeFile(join(cwd, "report.csv"), "a,b\n1,2\n");
    const ran = await gw("mail", "send", "--to", "bo@example.com", "--cc", "cy@example.com", "--subject", "Numbers", "--body-file", "body.txt", "--attach", "report.csv");
    expect(ran).toEqual({ exitCode: 0, output: "sent sent-1\n" });
    expect(google[0]?.headers.get("authorization")).toBe("Bearer at-refresh-1");
    const mime = Buffer.from((JSON.parse(google[0]?.body ?? "{}") as { raw: string }).raw, "base64url").toString("utf8");
    expect(mime).toContain("To: bo@example.com\r\nCc: cy@example.com\r\nSubject: Numbers");
    expect(mime).toContain(Buffer.from("Dzień dobry\nline two").toString("base64"));
    expect(mime).toContain(Buffer.from("a,b\n1,2\n").toString("base64"));
    expect(asked()?.body).toMatchObject({ action: "mail.send", conversationId: "conv-1", channel: "bo@example.com, cy@example.com" });
    expect(asked()?.body?.hold?.details).toBe("From: ana@example.com\nTo: bo@example.com\nCc: cy@example.com\nSubject: Numbers\nAttachments: report.csv (8B)\n\nDzień dobry\nline two");
    expect(daemon.at(-1)).toMatchObject({ path: "/capabilities/work-gmail/outward-action/outcome", body: { outcome: "ok" } });
    expect(extension.calls.every((call) => call.admitted)).toBe(true);
    expect(await listed("staged")).toEqual([]);
});

test("a held send waits, says so, and goes out only through the yes, as it was held", async () => {
    world.verdict = { verdict: "hold", reason: "google mail.send requires owner approval", approvalId: "google-1" };
    const ran = await gw("mail", "send", "--to", "bo@example.com", "--subject", "Hi", "--body", "Hello");
    expect(ran.exitCode).toBe(0);
    expect(ran.output).toContain("Held for the owner's approval as google-1: google mail.send requires owner approval. Nothing was sent");
    expect(google).toEqual([]);
    const json = await gw("--json", "mail", "send", "--to", "bo@example.com", "--subject", "Hi", "--body", "Hello");
    expect(JSON.parse(json.output)).toEqual({ held: true, approvalId: "google-1", reason: "google mail.send requires owner approval" });

    world.answer = () => Response.json({ id: "sent-2" });
    const digest = asked()?.body?.hold?.digest ?? "";
    expect(await extension.perform(yes(digest))).toEqual({ outcome: "done", result: "sent-2" });
    expect(google).toHaveLength(1);
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused" });
    expect(google).toHaveLength(1);
});

test("an approval never runs on a card that signs in as someone else, or is read-only now", async () => {
    world.verdict = { verdict: "hold", reason: "held", approvalId: "google-1" };
    await gw("mail", "send", "--to", "bo@example.com", "--subject", "Hi", "--body", "Hello");
    const digest = asked()?.body?.hold?.digest ?? "";
    world.card = { ...CARD, config: { ...CARD.config, email: "other@example.com" } };
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused", error: expect.stringContaining("now signs in as other@example.com") });
    world.card = { ...CARD, config: { ...CARD.config, access: "read" } };
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused", error: expect.stringContaining("read-only now") });
    expect(google).toEqual([]);
});

test("a denied change is refused with the rule's reason, after the owner's rules saw which meeting it is", async () => {
    world.verdict = { verdict: "deny", reason: "google calendar.write is refused by the action rules" };
    world.answer = ({ method }) =>
        method === "GET" ? Response.json({ id: "e1", summary: "Review", start: { dateTime: "2026-12-24T14:00:00Z" }, end: { dateTime: "2026-12-24T15:00:00Z" }, attendees: [{ email: "bo@example.com" }] }) : undefined;
    expect(await gw("cal", "delete", "e1")).toEqual({ exitCode: 2, output: "gw: google calendar.write is refused by the action rules\n" });
    expect(google.map(({ method }) => method)).toEqual(["GET"]);
    expect(asked()?.body?.hold).toMatchObject({
        summary: "Cancel calendar event: Review, 2026-12-24T14:00:00Z",
        details: "Event: Review, 2026-12-24T14:00:00Z to 2026-12-24T15:00:00Z\nCalendar: primary\nGoogle writes to: bo@example.com",
    });
});

test("a held upload keeps its file until the yes, and sends exactly that file", async () => {
    world.verdict = { verdict: "hold", reason: "held", approvalId: "google-1" };
    await writeFile(join(cwd, "plan.md"), "# The plan");
    expect((await gw("drive", "put", "plan.md", "--folder", "f1")).output).toContain("Held for the owner's approval as google-1");
    expect(await listed("staged")).toHaveLength(1);
    await writeFile(join(cwd, "plan.md"), "# Something else");
    world.answer = receiving({ id: "up-1", name: "plan.md", webViewLink: "https://drive.google.com/up-1" });
    const digest = asked()?.body?.hold?.digest ?? "";
    expect(await extension.perform(yes(digest))).toEqual({ outcome: "done", result: "https://drive.google.com/up-1" });
    expect(google.map(({ method, body }) => [method, body])).toEqual([
        ["POST", '{"name":"plan.md","parents":["f1"],"mimeType":"text/markdown"}'],
        ["PUT", "# The plan"],
    ]);
    expect(google[1]?.headers.get("content-type")).toBe("text/markdown");
    expect(await listed("staged")).toEqual([]);
});

test("an upload Drive never opened reached nobody; one that failed after its bytes went may be there", async () => {
    world.verdict = { verdict: "hold", reason: "held", approvalId: "google-1" };
    await writeFile(join(cwd, "plan.md"), "# The plan");
    await gw("drive", "put", "plan.md");
    const digest = asked()?.body?.hold?.digest ?? "";
    world.answer = () => new Response("", { status: 403 });
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused" });
    world.answer = (call) => (call.method === "PUT" ? new Response("", { status: 502 }) : receiving({})(call));
    google = [];
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "uncertain" });
    expect(google.map(({ method }) => method)).toEqual(["POST", "PUT"]);
    expect(await listed("staged")).toHaveLength(1);
});

test("an upload whose kept file is gone or changed sends nothing", async () => {
    world.verdict = { verdict: "hold", reason: "held", approvalId: "google-1" };
    await writeFile(join(cwd, "plan.md"), "# The plan");
    await gw("drive", "put", "plan.md");
    const digest = asked()?.body?.hold?.digest ?? "";
    const [kept = ""] = await listed("staged");
    await writeFile(join(extension.api.stateDir, "staged", kept), "# Tampered");
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused", error: expect.stringContaining("no longer kept as it was proposed") });
    await rm(join(extension.api.stateDir, "staged", kept));
    expect(await extension.perform(yes(digest))).toMatchObject({ outcome: "refused" });
    expect(google).toEqual([]);
});

test("a file larger than one piece travels both ways whole", async () => {
    const large = Buffer.alloc(16 * 1024 * 1024 + 7, "x");
    large.write("end", large.byteLength - 3);
    await writeFile(join(cwd, "video.bin"), large);
    world.answer = (call) => {
        const { url, headers } = call;
        if (call.method !== "GET") {
            return receiving({ id: "up-1", name: "video.bin" })(call);
        }
        const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "");
        if (range === null) {
            return Response.json({ id: "up-1", name: "video.bin", mimeType: "application/octet-stream", size: String(large.byteLength) });
        }
        expect(url.searchParams.get("alt")).toBe("media");
        const from = Number(range[1]);
        const piece = large.subarray(from, Number(range[2]) + 1);
        return new Response(Uint8Array.from(piece), { status: 206, headers: { "content-range": `bytes ${from}-${from + piece.byteLength - 1}/${large.byteLength}` } });
    };
    expect(await gw("drive", "put", "video.bin")).toEqual({ exitCode: 0, output: "up-1  video.bin\n" });
    expect(google[1]?.body).toBe(large.toString("latin1"));
    expect((await gw("drive", "get", "up-1")).output).toContain("too large to print: pass --out");
    expect(await gw("drive", "get", "up-1", "--out", "copy.bin")).toMatchObject({ exitCode: 0, output: expect.stringContaining("copy.bin") });
    expect((await readFile(join(cwd, "copy.bin"))).equals(large)).toBe(true);
    expect((await readdir(cwd)).toSorted()).toEqual(["agent.token", "copy.bin", "video.bin"]);
});

test("attachments are saved where the agent stands", async () => {
    world.answer = ({ url }) =>
        url.pathname.endsWith("/attachments/a1")
            ? Response.json({ data: Buffer.from("%PDF").toString("base64url") })
            : Response.json({ id: "m1", threadId: "t1", payload: { parts: [{ filename: "offer.pdf", mimeType: "application/pdf", body: { attachmentId: "a1", size: 4 } }] } });
    const ran = await gw("mail", "attachments", "m1", "--download", ".");
    expect(ran.exitCode).toBe(0);
    expect(await readFile(join(cwd, ran.output.trim()), "utf8")).toBe("%PDF");
});

test("a read-only card refuses every writing command before the rules or Google are asked", async () => {
    world.card = { ...CARD, config: { ...CARD.config, access: "read" } };
    const ran = await gw("mail", "label", "m1", "--add", "Work");
    expect(ran.exitCode).toBe(2);
    expect(ran.output).toContain('"work-gmail (ana@example.com)" is connected read-only, so mail label is not available.');
    expect([google, daemon]).toEqual([[], []]);
});

test("a missing file, an unknown flag and a dead sign-in each end the command with 2, on stdout", async () => {
    expect(await gw("mail", "send", "--to", "a@x.com", "--subject", "s", "--body-file", "nope.txt")).toMatchObject({ exitCode: 2, output: expect.stringContaining("gw: ENOENT") });
    expect(await gw("mail", "send", "--attachh", "x")).toMatchObject({ exitCode: 2, output: expect.stringContaining("did you mean --attach?") });
    world.card = { ...CARD, config: { ...CARD.config, refreshToken: "" } };
    expect(await gw("mail", "labels")).toMatchObject({ exitCode: 2, output: expect.stringContaining("missing its refresh token") });
});

test("help is said without a connection, and help on a command never runs it", async () => {
    expect(await gw("help")).toMatchObject({ exitCode: 0, output: expect.stringContaining("gw: Gmail, Calendar, Drive") });
    expect(await gw("cal", "delete", "e1", "--help")).toMatchObject({ exitCode: 0, output: expect.stringContaining("gw cal delete <eventId>") });
    expect(await gw("mail", "frobnicate")).toMatchObject({ exitCode: 2, output: expect.stringContaining('"mail frobnicate" is not a command.') });
    expect([google, daemon]).toEqual([[], []]);
});

test("gw accounts says what each card is and what keeps it from working", async () => {
    expect(await gw("accounts")).toEqual({ exitCode: 0, output: "work-gmail  ana@example.com  personal grant  read & write\n" });
    world.card = { ...CARD, config: { ...CARD.config, refreshToken: "" } };
    expect((await gw("accounts")).output).toContain("⚠ the card is missing its refresh token");
});

test("a sign-in approved in another browser is exchanged and stored by the backend, and never printed", async () => {
    const ran = await gw("auth", "exchange", "--code", "http://127.0.0.1:9004/?state=x&code=4%2Fabc");
    expect(ran).toEqual({ exitCode: 0, output: 'Signed in: "work-gmail (ana@example.com)" now holds the new grant (the next gw command picks it up).\n(granted: mail)\n' });
    expect(daemon).toEqual([
        { path: "/capabilities/work-gmail/oauth-token", body: { binding: { mode: "user", clientId: "own-client" }, previous: "refresh-1", refreshToken: "refresh-2", login: true } as DaemonCall["body"] },
    ]);
    world.card = { ...CARD, config: { mode: "user", email: "ana@example.com", refreshToken: "refresh-1" } };
    expect(await gw("auth", "login")).toMatchObject({ exitCode: 2, output: expect.stringContaining("has no OAuth client of its own") });
});

test("the agent's environment names the account and holds no credential, and every outward command is the backend's to gate", () => {
    const [spec] = manifest.contributes.capabilities;
    expect(Object.keys(spec?.env ?? {}).toSorted()).toEqual(["GOOGLE_ACCESS", "GOOGLE_EMAIL", "GOOGLE_MODE"]);
    const secrets = (spec?.fields ?? []).filter((field) => field.secret === true).map((field) => field.key);
    expect(secrets.toSorted()).toEqual(["clientSecret", "refreshToken", "serviceAccountKey"]);
    for (const template of Object.values(spec?.env ?? {})) {
        expect(secrets.some((key) => template.includes(`\${${key}}`))).toBe(false);
    }
    expect((spec?.commandActions ?? []).every((entry) => entry.gatedBy === "backend")).toBe(true);
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: a tool whose schema could not be
// held there would be listed as an object of any arguments, its parameters' names and types lost to the model.
test("every tool is listed to a local model inside what llama.cpp reads", async () => {
    expect(projectedOutsideSubset(await extension.tools(CARD))).toEqual([]);
});
