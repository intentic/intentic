import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { AgentApiError, type AgentApi, ERROR_CODES } from "./api.js";
import type { AgentConnection } from "./client.js";
import { NO_CREATOR } from "./listener.js";
import { createControlRoutes, pickConnection } from "./routes.js";

// What the `whatsapp-agent` CLI gets back from the gateway: one recipient, the owner, through the agent they wrote to
// last; files typed by their extension; and a refusal that says what to do.

const connectionOf = (slotId: string, over: { creator?: string; heardAt?: number; api?: Partial<AgentApi> } = {}): AgentConnection => ({
    slotId,
    api: unstubbed<AgentApi>("api", over.api ?? {}),
    agentId: () => "42",
    creator: () => over.creator,
    creatorName: () => "Alex",
    heardAt: () => over.heardAt,
    answersFrom: () => 0,
    alive: () => true,
    listen: () => {},
    close: () => {},
    forget: async () => {},
});

const routesOf = (connections: AgentConnection[], said: Array<[string, string]> = [], mediaDir = mkdtempSync(join(tmpdir(), "wa-agent-media-"))) =>
    createControlRoutes({
        connections: () => new Map(connections.map((each) => [each.slotId, each])),
        say: async (connection, text) => void said.push([connection.slotId, text]),
        mediaDir,
        log: { info: () => {}, warn: () => {}, error: () => {} },
    });

const ask = (routes: ReturnType<typeof routesOf>, method: string, url: string, body: object = {}) => routes({ method, url }, async () => JSON.stringify(body));

test("the CLI writes through the agent the owner wrote to last, and only through one that knows its owner", () => {
    const older = connectionOf("whatsapp-agent", { creator: "user:1", heardAt: 100 });
    const newer = connectionOf("whatsapp-agent-2", { creator: "user:1", heardAt: 200 });
    expect(pickConnection(new Map([["a", older], ["b", newer]]))).toBe(newer);
    expect(pickConnection(new Map([["a", connectionOf("whatsapp-agent")]]))).toEqual({ status: 409, body: NO_CREATOR });
    expect(pickConnection(new Map())).toMatchObject({ status: 503 });
});

test("send goes out through the picked agent; with no text it is refused", async () => {
    const said: Array<[string, string]> = [];
    const routes = routesOf([connectionOf("whatsapp-agent", { creator: "user:1" })], said);
    expect((await ask(routes, "POST", "/send", { text: "the build passed" }))?.status).toBeUndefined();
    expect(said).toEqual([["whatsapp-agent", "the build passed"]]);
    expect(await ask(routes, "POST", "/send", { text: " " })).toMatchObject({ status: 400 });
});

test("a file is uploaded, then sent as what its extension makes it, a document keeping its name and caption", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-agent-file-"));
    const path = join(dir, "report.pdf");
    writeFileSync(path, "%PDF-1.7");
    const sent: unknown[] = [];
    const uploads: unknown[] = [];
    const routes = routesOf([
        connectionOf("whatsapp-agent", {
            creator: "user:1",
            api: {
                upload: async (file) => {
                    uploads.push({ name: file.name, mimeType: file.mimeType, size: file.bytes.length });
                    return "m-1";
                },
                sendMedia: async (...args) => {
                    sent.push(args);
                    return "wamid.F";
                },
            },
        }),
    ]);
    expect(await ask(routes, "POST", "/send-file", { path, caption: "Q3 numbers" })).toEqual({ body: `Sent ${path} as a document.` });
    expect(uploads).toEqual([{ name: "report.pdf", mimeType: "application/pdf", size: 8 }]);
    expect(sent).toEqual([["user:1", "document", "m-1", { caption: "Q3 numbers", filename: "report.pdf" }]]);
    expect(await ask(routes, "POST", "/send-file", { path: join(dir, "missing.pdf") })).toMatchObject({ status: 404 });
});

test("download saves what the agent that received it holds, under its type's extension", async () => {
    const mediaDir = mkdtempSync(join(tmpdir(), "wa-agent-dl-"));
    const elsewhere = connectionOf("whatsapp-agent", {
        api: {
            mediaInfo: async () => {
                throw new AgentApiError(400, ERROR_CODES.invalid, "Unknown media id");
            },
        },
    });
    const holder = connectionOf("whatsapp-agent-2", {
        api: {
            mediaInfo: async () => ({ url: "https://lookaside.fbsbx.com/agent/v1/media/m-2/content", mimeType: "application/pdf" }),
            download: async () => new TextEncoder().encode("%PDF"),
        },
    });
    const routes = routesOf([elsewhere, holder], [], mediaDir);
    const answer = await ask(routes, "POST", "/download", { id: "m-2" });
    expect(answer).toEqual({ body: join(mediaDir, "m-2.pdf") });
    expect(readFileSync(join(mediaDir, "m-2.pdf"), "utf8")).toBe("%PDF");
    expect(await ask(routesOf([elsewhere]), "POST", "/download", { id: "m-9" })).toMatchObject({ status: 404 });
    // The id is the caller's text, and it names a file here.
    expect(await ask(routes, "POST", "/download", { id: "../../m/2" })).toEqual({ body: join(mediaDir, ".._.._m_2.pdf") });
});
