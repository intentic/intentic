import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { NixCoverage } from "@intentic/sandbox-contract/schemas/environment";
import { NeedRaiseSchema } from "@intentic/sandbox-contract/schemas/needs";
import { nixKeptPath } from "./nix-profile.js";

// `environment retire` against a stub daemon of the suite's own: what `--check` prints from the coverage route, the ask
// a retirement files, and the record `--keep` writes beside the Nix declaration.

const BIN = join(packageRoot(import.meta.url), "bin");

const COVERAGE: NixCoverage = {
    profile: { generation: 4, packages: ["intentic.rust", "fd"] },
    blocks: [
        {
            block: "rust",
            commands: [
                { name: "cargo", nix: true, at: "/usr/local/cargo/bin" },
                { name: "rustup", nix: false, at: "/usr/local/cargo/bin" },
            ],
            variables: [{ name: "RUSTUP_HOME", nix: false }],
        },
        { block: "fd", commands: [{ name: "fd", nix: true, at: "/usr/local/bin" }], variables: [] },
        { block: "cuda", stays: "a GPU driver or toolkit, which the host's devices need from the image", commands: [], variables: [] },
    ],
};

interface Seen {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
}

let server: Server;
let port = 0;
let root = "";
const seen: Seen[] = [];

beforeEach(async () => {
    seen.length = 0;
    root = mkdtempSync(join(tmpdir(), "environment-retire-"));
    writeFileSync(join(root, "agent.token"), "agent-token-for-the-suite\n");
    server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
            raw += chunk.toString();
        });
        request.on("end", () => {
            // Only what the command sent: a port scanner's probe carries no agent token.
            if (request.headers["x-intentic-agent"] === undefined) {
                response.writeHead(404);
                response.end();
                return;
            }
            seen.push({ method: request.method ?? "", path: request.url ?? "", body: raw === "" ? undefined : JSON.parse(raw) });
            const answer =
                request.url === "/environment/nix-coverage"
                    ? COVERAGE
                    : { state: "open", message: "Asked the owner to move rust from the sandbox image to its Nix profile.", need: undefined };
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(answer));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe's name or null.
    port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
});

const retire = (args: readonly string[]): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [join(BIN, "environment"), "retire", ...args], {
            env: {
                ...process.env,
                SANDBOX_PORT: String(port),
                INTENTIC_AGENT_TOKEN_PATH: join(root, "agent.token"),
                INTENTIC_TURN_OWNER: "conv-retire",
                INTENTIC_QUEUE_CAPTURE_DIR: join(root, "queue"),
                INTENTIC_ENVIRONMENT_ROOT: root,
            },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });

describe("environment retire", () => {
    it("--check names the profile and, per block, what the profile does not give yet", async () => {
        const { code, stdout } = await retire(["--check"]);
        expect(code).toBe(0);
        expect(stdout).toContain("Nix profile: generation 4, built from intentic.rust fd.");
        expect(stdout).toContain("rust: 2 of 3 not from the Nix profile yet");
        expect(stdout).toContain("not from Nix: rustup (/usr/local/cargo/bin), RUSTUP_HOME");
        expect(stdout).toContain("fd: everything it gives comes from the Nix profile: ready to retire");
        expect(stdout).toContain("cuda: reads as the image's: a GPU driver");
        expect(seen.map((entry) => `${entry.method} ${entry.path}`)).toEqual(["GET /environment/nix-coverage"]);
        const one = await retire(["--check", "fd"]);
        expect(one.stdout).not.toContain("rust:");
        const unknown = await retire(["--check", "nope"]);
        expect(unknown.code).toBe(2);
        expect(unknown.stdout).toContain("no approved block named nope: the blocks are rust, fd, cuda");
    });

    it("files one removal naming the profile's attributes and what goes without a stand-in", async () => {
        const { code, stdout } = await retire([
            "rust",
            "--by",
            "intentic.rust",
            "--without",
            "rustup,RUSTUP_HOME",
            "--why",
            "Rust from Nix",
            "--wait",
            "0",
        ]);
        expect(code).toBe(3);
        expect(stdout).toContain("Asked the owner");
        const posted = NeedRaiseSchema.parse(seen[0]?.body);
        expect(seen[0]?.path).toBe("/needs/ask");
        expect(posted.ask).toEqual({
            kind: "environment",
            tool: "rust",
            remove: true,
            replacedBy: ["intentic.rust"],
            without: ["rustup", "RUSTUP_HOME"],
        });
        expect(posted.why).toBe("Rust from Nix");
    });

    it("asks nothing without the attributes that replace the block, or without one block named", async () => {
        const bare = await retire(["rust"]);
        expect(bare.code).toBe(2);
        expect(bare.stdout).toContain("--by <attr>");
        const two = await retire(["rust", "fd", "--by", "fd"]);
        expect(two.code).toBe(2);
        expect(seen).toEqual([]);
    });

    it("--keep records why a block stays, beside the Nix declaration, keeping what was recorded before", async () => {
        expect((await retire(["fd", "--keep"])).code).toBe(2);
        expect((await retire(["fd", "--keep", "--why", "scripts call fdfind"])).code).toBe(0);
        expect((await retire(["rust", "--keep", "--why", "rustup manages the toolchain"])).code).toBe(0);
        expect(JSON.parse(readFileSync(nixKeptPath(root), "utf8"))).toEqual({ fd: "scripts call fdfind", rust: "rustup manages the toolchain" });
        const unknown = await retire(["nope", "--keep", "--why", "x"]);
        expect(unknown.code).toBe(2);
        expect(unknown.stdout).toContain("no approved block named nope");
    });
});
