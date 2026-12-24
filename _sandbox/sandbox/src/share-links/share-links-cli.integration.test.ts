import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";

// The agent's `share-links` command against a stand-in daemon: what it sends for a path seen from the agent's shell,
// what it prints of the link, and that a refusal reaches stdout in the daemon's words with exit 1.

const BIN = join(packageRoot(import.meta.url), "bin", "share-links");
const HOME = mkdtempSync(join(tmpdir(), "share-links-cli-"));
const TOKEN = join(HOME, "agent.token");
const WORKSPACE = join(HOME, "work");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");
mkdirSync(join(WORKSPACE, "site"), { recursive: true });
writeFileSync(join(WORKSPACE, "site", "index.html"), "<h1>hi</h1>");

const LINK: ShareLink = {
    id: "AAAAAAAAAAAAAAAAAAAAAA",
    title: "site",
    source: { kind: "folder", path: "site" },
    access: { kind: "link" },
    url: "https://share.example/s/AAAAAAAAAAAAAAAAAAAAAA#key",
    state: "live",
    createdAt: 1,
    updatedAt: 1,
    expiresAt: Date.UTC(2027, 0, 13),
    notify: false,
    bytes: 100,
    files: 1,
    views: 0,
    lastViewedAt: null,
    viewers: [],
};

interface Seen {
    readonly line: string;
    readonly body: unknown;
}

let server: Server;
let port = 0;
const seen: Seen[] = [];
let refuse: string | undefined;
let kept: ShareLink = LINK;
let listed: object = { available: true };

beforeAll(async () => {
    server = createServer((request, response) => {
        let text = "";
        request.on("data", (chunk: Buffer) => {
            text += chunk.toString();
        });
        request.on("end", () => {
            seen.push({ line: `${request.method ?? ""} ${request.url ?? ""}`, body: text === "" ? undefined : JSON.parse(text) });
            if (refuse !== undefined) {
                response.writeHead(403, { "content-type": "application/json" });
                response.end(JSON.stringify({ message: refuse }));
                return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(request.method === "GET" ? { ...listed, links: [kept] } : kept));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo.
    port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
});

beforeEach(() => {
    seen.length = 0;
    refuse = undefined;
    kept = LINK;
    listed = { available: true };
});

const run = (args: readonly string[]): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [BIN, ...args], {
            cwd: WORKSPACE,
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli", WORKSPACE_ROOT: WORKSPACE },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });

test("create sends a folder by its workspace path and prints the link", async () => {
    const { code, stdout } = await run(["create", "./site", "--invite", "bo@example.com", "--expires", "7d"]);
    expect(code).toBe(0);
    expect(seen).toEqual([
        {
            line: "POST /share-links",
            body: { source: { kind: "folder", path: "site" }, title: "site", access: { kind: "invite", emails: ["bo@example.com"] }, expiry: "7d", notify: false },
        },
    ]);
    expect(stdout).toContain(`expires 2027-01-13, id ${LINK.id}):\n${LINK.url}\nIt opens while this sandbox is off.`);
});

test("a link this sandbox serves itself is said to open while it runs, and a sandbox with no platform still makes one", async () => {
    kept = { ...LINK, keptBy: "sandbox" };
    expect((await run(["create", "site"])).stdout).toContain("It opens while this sandbox runs");
    listed = { available: false, unavailable: "no-platform", keepsHere: true };
    expect((await run(["list"])).stdout).toContain("a new link is served by this sandbox and opens while it runs");
    for (const without of [{ available: false, unavailable: "no-platform", keepsHere: false }, { available: false, unavailable: "unreachable", keepsHere: true }]) {
        listed = without;
        expect((await run(["list"])).stdout).toContain("no new link can be made now");
    }
});

test("a refusal is printed as the daemon worded it, with exit 1", async () => {
    refuse = "queued for the owner: nothing was published";
    const { code, stdout } = await run(["create", "site"]);
    expect(code).toBe(1);
    expect(stdout).toBe("share-links: queued for the owner: nothing was published\n");
});

test("list, update and stop name the link by its id", async () => {
    expect((await run(["list"])).stdout).toContain(`${LINK.id}  live  anyone with the link  1 file  0 views  expires 2027-01-13  "site"\n    ${LINK.url}`);
    expect((await run(["update", LINK.id])).code).toBe(0);
    expect((await run(["stop", LINK.id])).stdout).toContain("stopped");
    expect(seen.map((entry) => entry.line)).toEqual(["GET /share-links", "POST /share-links/update", "POST /share-links/remove"]);
    expect((await run(["create", "../outside.txt"])).stdout).toContain("is not inside the workspace");
});
