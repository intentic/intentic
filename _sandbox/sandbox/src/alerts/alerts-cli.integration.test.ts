import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { type Alert, AlertDoneSchema, type AlertRaise, AlertRaiseSchema } from "@intentic/sandbox-contract/schemas/alerts";
import { createAlertStore } from "./alerts-store.js";

// The `alerts` command against a real store behind the contract's own routes: a job acts on its exit code alone, and
// posting in the owner's name on a wrong one cannot be taken back.

const nothing = (): void => undefined;
const DIR = mkdtempSync(join(tmpdir(), "alerts-cli-"));
const TOKEN = join(DIR, "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");
const FILE = join(DIR, "alert.json");
const RAISE: AlertRaise = { title: "theo posted on X", action: "Reply", minutes: 1, otherwise: "Nothing is sent", choices: [{ id: "a", text: "first" }] };
writeFileSync(FILE, JSON.stringify(RAISE));

let at = 0;
const store = createAlertStore({ now: () => at, changed: nothing, raised: nothing, nudged: nothing, ended: nothing, wake: () => nothing });

const routeOf = (procedure: "raise" | "wait" | "done", input: unknown): string => {
    const route = sandboxRequestFor(["alerts", procedure], input);
    return `${route?.method} ${route?.path.split("?")[0]}`;
};
const answerTo = (line: string, body: unknown, id: string): Alert | undefined => {
    if (line === routeOf("raise", RAISE)) {
        return store.raise(AlertRaiseSchema.parse(body), "conv-cli");
    }
    if (line === routeOf("wait", { id, seconds: 90 })) {
        return store.list().alerts.find((alert) => alert.id === id);
    }
    if (line === routeOf("done", { id, ok: true, words: "x" })) {
        const { ok, words, url } = AlertDoneSchema.parse({ id, ...(body as object) });
        return store.done(id, url === undefined ? { ok, words } : { ok, words, url });
    }
    return undefined;
};

const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
    });
    request.on("end", () => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        const said = answerTo(`${request.method} ${path}`, raw === "" ? undefined : JSON.parse(raw), decodeURIComponent(path.split("/")[2] ?? ""));
        response.writeHead(said === undefined ? 404 : 200, { "content-type": "application/json" });
        response.end(JSON.stringify(said ?? { message: "No alert is named that here." }));
    });
});
beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(DIR, { recursive: true, force: true });
});

const run = (...args: readonly string[]): Promise<{ readonly code: number | null; readonly stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn("node", [join(packageRoot(import.meta.url), "bin", "alerts"), ...args], {
            // SAFETY: a listening TCP server's address is always an AddressInfo.
            env: { ...process.env, SANDBOX_PORT: String((server.address() as AddressInfo).port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli" },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });
const raised = async (): Promise<string> => {
    const { code, stdout } = await run("raise", FILE);
    expect(code).toBe(0);
    return (JSON.parse(stdout) as Alert).id;
};

test("exits 0 only for a person's answer, with the words to send, and files what came of it", async () => {
    const id = await raised();
    store.answer(id, { kind: "send", choice: "a", text: "first, mine" }, "owner@example.com");
    const waited = await run("wait", id);
    expect(waited.code).toBe(0);
    expect(JSON.parse(waited.stdout)).toMatchObject({ answer: { text: "first, mine" } });
    expect((await run("done", id, "Reply posted", "--url", "https://x.com/me/status/1")).code).toBe(0);
    expect(store.get(id)?.outcome).toMatchObject({ ok: true, words: "Reply posted", url: "https://x.com/me/status/1" });
});

test("a direct reply in flight keeps the CLI waiting until the sandbox reports its outcome", async () => {
    const receipt = Promise.withResolvers<{ ok: boolean; words: string; url: string }>();
    const { id } = store.raise({ ...RAISE, delivery: { kind: "x-reply", account: "x" } }, "conv-cli", () => receipt.promise);
    store.answer(id, { kind: "send", text: "first" }, undefined);
    expect((await run("wait", id, "--for", "0")).code).toBe(3);
    const outcome = { ok: true, words: "Reply posted", url: "https://x.com/me/status/2" };
    receipt.resolve(outcome);
    const waited = await run("wait", id);
    expect(waited.code).toBe(0);
    expect(JSON.parse(waited.stdout)).toMatchObject({ outcome });
});

test("one that still stands says so, like every asking command, and holds the shell's clock while it waits", async () => {
    const id = await raised();
    const capture = mkdtempSync(join(DIR, "capture-"));
    process.env["INTENTIC_QUEUE_CAPTURE_DIR"] = capture;
    const waited = await run("wait", id, "--for", "0");
    delete process.env["INTENTIC_QUEUE_CAPTURE_DIR"];
    expect(waited.code).toBe(3);
    expect(JSON.parse(waited.stdout)).toMatchObject({ id, state: "open" });
    const [record = ""] = readdirSync(capture);
    expect(Number(readFileSync(join(capture, record), "utf8").split(" ")[1])).toBeGreaterThan(0);
    store.answer(id, { kind: "skip" }, undefined);
});

test("a skip, a lapse and no verdict each exit their own way", async () => {
    const skipped = await raised();
    store.answer(skipped, { kind: "skip" }, undefined);
    const lapsed = await raised();
    at += 60_000;
    expect(await Promise.all([run("wait", skipped), run("wait", lapsed), run("wait", "alert_gone")]).then((all) => all.map(({ code }) => code))).toEqual([1, 4, 2]);
});
