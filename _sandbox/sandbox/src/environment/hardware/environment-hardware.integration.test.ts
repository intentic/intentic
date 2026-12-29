import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { EnvironmentHardware, HardwareNeeds } from "@intentic/sandbox-contract/schemas/hardware-needs";

// `environment hardware` against a stub daemon of the suite's own: the words it takes, what it sends, what it says back.

const BIN = join(packageRoot(import.meta.url), "bin");

let server: Server;
let port = 0;
let root = "";
const NOTHING: EnvironmentHardware = { needs: {}, lacks: [] };
let held = NOTHING;
const sent: { readonly method: string; readonly body: HardwareNeeds | undefined }[] = [];

beforeEach(async () => {
    sent.length = 0;
    held = NOTHING;
    root = mkdtempSync(join(tmpdir(), "environment-hardware-"));
    writeFileSync(join(root, "agent.token"), "agent-token-for-the-suite\n");
    server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
            raw += chunk.toString();
        });
        request.on("end", () => {
            if (request.headers["x-intentic-agent"] === undefined || request.url !== "/environment/hardware") {
                response.writeHead(404);
                response.end();
                return;
            }
            const body = raw === "" ? undefined : (JSON.parse(raw) as HardwareNeeds);
            sent.push({ method: request.method ?? "", body });
            if (body !== undefined) {
                held = { needs: body, lacks: body.gpu === true ? ["gpu"] : [] };
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ hardware: held }));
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

const hardware = (...args: readonly string[]): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [join(BIN, "environment"), "hardware", ...args], {
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: join(root, "agent.token"), INTENTIC_ENVIRONMENT_ROOT: root },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });

it("replaces what is asked, says it back with what this sandbox lacks, and takes it away again", async () => {
    expect(await hardware()).toEqual({ code: 0, stdout: "This environment asks nothing in particular of a computer.\n" });
    const set = await hardware("gpu", "mem=32G", "processor=amd64");
    expect(set).toEqual({
        code: 0,
        stdout: "This environment needs: a GPU, 32 GB of memory, a processor of type x64.\nThis sandbox does not have it all where it runs now: GPU.\n",
    });
    expect((await hardware("memory=1.5G")).stdout).toContain("1.5 GB of memory.\nThis sandbox has all of it");
    await hardware("--clear");
    expect(sent).toEqual([
        { method: "GET", body: undefined },
        { method: "PUT", body: { gpu: true, memoryMb: 32_768, processor: "x64" } },
        { method: "PUT", body: { memoryMb: 1536 } },
        { method: "PUT", body: {} },
    ]);
});

it.each([[["tpu"], '"tpu"'], [["mem=lots", "gpu"], '"mem=lots"'], [["processor=sparc"], '"processor=sparc"'], [["gpu", "--clear"], "goes alone"]])(
    "sends nothing for words no computer can be asked: %j",
    async (args, why) => {
        const { code, stdout } = await hardware(...args);
        expect(code).toBe(2);
        expect(stdout).toContain(why);
        expect(sent).toEqual([]);
    },
);
