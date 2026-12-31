import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { shellScript } from "../../src/runtimes/opencode/shell/opencode-shell-script.js";
import { compile, compiler } from "./compile.js";

// OpenCode's shell in C held against the node script it stands in for: each case runs both, by the path OpenCode would
// run, against a daemon that answers what the case says, and compares everything either side could see of them: what was
// printed where, the exit code, and every request the daemon got.

const cc = compiler();
const native = requires(cc !== undefined, "a C compiler", { absentOnCi: "the image builds the native helpers with its own compiler" });

type Answer = (path: string, body: Record<string, unknown>) => unknown;
interface Asked {
    readonly path: string;
    readonly body: Record<string, unknown>;
}
interface Seen {
    readonly stdout: string;
    readonly stderr: string;
    readonly code: number | null;
    readonly asked: readonly Asked[];
}

let root = "";
let server: Server | undefined;
let answer: Answer = () => ({});
let asked: Asked[] = [];
const shells: { readonly name: string; readonly dir: string; readonly path: string }[] = [];

// One daemon behind both sockets; an answer that is a Buffer or string is sent as it is, in whatever pieces.
const listen = async (path: string): Promise<Server> => {
    const created = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            // SAFETY: both shells send a JSON object, and one that did not would fail the parse and the case with it.
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
            asked.push({ path: request.url ?? "", body });
            const reply = answer(request.url ?? "", body);
            if (Array.isArray(reply)) {
                response.writeHead(200);
                for (const part of reply) {
                    response.write(part);
                }
                response.end();
            } else if (reply === undefined) {
                response.writeHead(405).end();
            } else {
                response.writeHead(200, { "content-type": "application/json" }).end(typeof reply === "string" ? reply : JSON.stringify(reply));
            }
        });
    });
    await new Promise<void>((settle) => created.listen(path, settle));
    return created;
};

const servers: Server[] = [];
beforeAll(async () => {
    if (cc === undefined) {
        return;
    }
    root = await mkdtemp(join(tmpdir(), "opencode-shell-native-"));
    const built = join(root, "built");
    compile(cc, "opencode-shell.c", built);
    for (const name of ["script", "native"]) {
        const dir = join(root, name);
        await mkdir(dir);
        const path = join(dir, "bash");
        if (name === "native") {
            await copyFile(built, path);
        } else {
            await writeFile(path, shellScript(join(dir, "shell.sock"), process.env["NODE_BINARY"] ?? "/usr/bin/env node"));
        }
        await chmod(path, 0o755);
        shells.push({ name, dir, path });
        server = await listen(join(dir, "shell.sock"));
        servers.push(server);
    }
});
afterAll(async () => {
    for (const each of servers) {
        each.close();
    }
    await rm(root, { recursive: true, force: true });
});

interface Run {
    readonly args?: readonly string[];
    readonly session?: string | undefined;
    readonly input?: string;
    // Run through bash, the shell as $0: for a working directory or arguments node could not pass.
    readonly through?: string;
}

const seen = async (shell: (typeof shells)[number], run: Run): Promise<Seen> => {
    asked = [];
    const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_SESSION_ID: "session" in run ? run.session : "ses_1" };
    if (env["OPENCODE_SESSION_ID"] === undefined) {
        delete env["OPENCODE_SESSION_ID"];
    }
    const args = run.args ?? ["-c", "the command"];
    const child =
        run.through === undefined ? spawn(shell.path, args, { env, cwd: root }) : spawn("/bin/bash", ["-c", run.through, shell.path, ...args], { env, cwd: root });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.stdin.on("error", () => {});
    child.stdin.end(run.input ?? "");
    const code = await new Promise<number | null>((settle) => child.on("close", settle));
    // How output is cut into requests is a matter of when it arrived; what was sent in all is not.
    const merged: { path: string; body: Record<string, unknown> }[] = [];
    for (const { path, body } of asked) {
        const last = merged.at(-1);
        if (path === "/output" && last?.path === "/output") {
            last.body = { ...body, output: String(last.body["output"]) + String(body["output"]) };
        } else {
            merged.push({ path, body });
        }
    }
    return { stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), code, asked: merged };
};

// Both shells on one case, equal, and what they did.
const both = async (says: Answer, run: Run = {}): Promise<Seen> => {
    answer = says;
    const results: Seen[] = [];
    for (const shell of shells) {
        results.push(await seen(shell, run));
    }
    const [script, own] = results as [Seen, Seen];
    expect(own).toEqual(script);
    return own;
};

// A daemon that prepares `argv`, and masks what it prints by writing SECRET as ***.
const prepares =
    (plan: Record<string, unknown>, after: { readonly done?: unknown; readonly output?: (text: string) => unknown } = {}): Answer =>
    (path, body) =>
        path === "/prepare" ? plan : path === "/done" ? (after.done ?? {}) : (after.output?.(String(body["output"])) ?? { output: String(body["output"]).replaceAll("SECRET", "***") });
const sh = (script: string): string[] => ["/bin/bash", "-c", script];

describe.skipIf(!native.runs)(native.title("the native opencode shell"), () => {
    it("runs as bash whatever is not one command of a session", async () => {
        expect(await both(() => ({}), { session: undefined, args: ["-c", "echo $0 $1; exit 4", "zero", "one"] })).toMatchObject({ stdout: "zero one\n", code: 4, asked: [] });
        expect(await both(() => ({}), { session: "", args: ["-l", "--login", "-c", "echo hi >&2"] })).toMatchObject({ stderr: "hi\n", code: 0 });
        expect(await both(() => ({}), { args: ["-s"], input: "echo from stdin" })).toMatchObject({ stdout: "from stdin\n", asked: [] });
        expect(await both(() => ({}), { args: [], input: "echo no arguments" })).toMatchObject({ stdout: "no arguments\n", asked: [] });
        expect((await both(() => ({}), { args: ["-c"] })).code).toBe(2);
    });

    it("asks with the session, the command as written and where it is", async () => {
        const command = `echo "quoted" \\ 'x' \t\n\u0001 żółć 👍 $HOME`;
        const { asked: requests } = await both(prepares({ argv: sh("true"), masked: false }), { args: ["-l", "-c", command, "ignored"] });
        expect(requests).toEqual([{ path: "/prepare", body: { session: "ses_1", command, cwd: root } }]);
        await both(prepares({ argv: sh("true"), masked: false }), { through: `exec "$0" -c $'broken \\xff\\xe2\\x82 \\xf0\\x9f\\x91 end'` });
    });

    it("prints a refusal, and runs nothing it was not told how to run", async () => {
        expect(await both(() => ({ refused: "Not run: żółć \"no\"\n\u{1f44d}" }))).toMatchObject({ stdout: 'Not run: żółć "no"\n👍\n', code: 1 });
        expect((await both(() => ({ refused: "" }))).stdout).toBe("\n");
        const notRun = { stdout: "Not run: the sandbox daemon could not be reached to prepare this command.\n", stderr: "", code: 1 };
        for (const reply of [
            {},
            undefined,
            "not json",
            "[]",
            "null",
            '{"argv":["echo","x"]',
            '{"argv":["echo","x"]} extra',
            { argv: [] },
            { argv: ["echo", 1] },
            { argv: "echo" },
            { argv: ["/bin/echo", "x"], masked: true },
            { argv: ["/bin/echo", "x"], masked: true, run: 4 },
            { refused: 7 },
        ]) {
            expect(await both(() => reply)).toMatchObject(notRun);
        }
        expect(await both(() => ({ argv: sh("echo ran") }), { through: 'mkdir -p gone && cd gone && rmdir ../gone && exec "$0" -c x' })).toMatchObject(notRun);
    });

    it("reads an answer however it is sent and written", async () => {
        const plan = String.raw`{ "masked" : false , "other":{"a":[1,-2.5e3,{"argv":["no"]}],"b":null,"c":true}, "argv":["\/bin/ec\u0068o","\ud83d\udc4d","\ud83d","tab\t\b\f\n\r\"\\"], "run":null }`;
        const bytes = Buffer.from(plan);
        const { stdout } = await both((path) => (path === "/prepare" ? [bytes.subarray(0, 9), bytes.subarray(9, 200), bytes.subarray(200)].filter((part) => part.length > 0) : {}));
        expect(stdout).toBe('👍 \ufffd tab\t\b\f\n\r"\\\n');
    });

    it("runs a plain command with its own streams, and lets go of its run", async () => {
        expect(await both(prepares({ argv: sh("cat; echo err >&2; exit 7"), masked: false }), { input: "typed" })).toMatchObject({ stdout: "typed", stderr: "err\n", code: 7 });
        const noted = await both(prepares({ argv: sh("echo out"), masked: false, run: "r1" }, { done: { note: "still running as job 4" } }));
        expect(noted.stdout).toBe("out\n\nstill running as job 4\n");
        expect(noted.asked.at(-1)).toEqual({ path: "/done", body: { run: "r1" } });
        expect((await both(prepares({ argv: sh("exit 3"), masked: false, run: "r1" }, { done: "broken" }))).code).toBe(3);
        expect((await both(prepares({ argv: sh("kill -9 $$"), masked: false, run: "r1" }))).code).toBe(128);
        expect(await both(prepares({ argv: ["/no/such/program", "x"], masked: false, run: "r1" }))).toMatchObject({
            stderr: "failed to start /no/such/program: spawn /no/such/program ENOENT\n",
            code: 127,
        });
        expect((await both(prepares({ argv: [root], masked: false }))).code).toBe(127);
    });

    it("shows a masked command's output only as the daemon masked it", async () => {
        const { stdout, stderr, code, asked: requests } = await both(prepares({ argv: sh("echo a SECRET; sleep 0.1; echo b SECRET >&2; sleep 0.1; printf 'no newline SECRET'; exit 5"), masked: true, run: "r2" }));
        expect({ stdout, stderr, code }).toEqual({ stdout: "a ***\nb ***\nno newline ***", stderr: "", code: 5 });
        expect(requests.map(({ path }) => path)).toEqual(["/prepare", "/output", "/done"]);
        expect(await both(prepares({ argv: sh("cat; exit 0"), masked: true, run: "r2" }), { input: "not read" })).toMatchObject({ stdout: "", code: 0 });
        expect((await both(prepares({ argv: sh("echo x; kill -15 $$"), masked: true, run: "r2" }, { done: { note: "n" } }))).stdout).toBe("x\n\nn\n");
        const failed = await both(prepares({ argv: ["/no/such/program"], masked: true, run: "r2" }));
        expect(failed.stdout).toBe("failed to start /no/such/program: spawn /no/such/program ENOENT\n");
        await both(prepares({ argv: [root], masked: true, run: "r2" })); // a directory: whatever Node makes of it
    });

    it("keeps bytes that are no text from splitting or losing what is around them", async () => {
        const { stdout } = await both(prepares({ argv: sh(String.raw`printf 'a\xff\xe2\x82b\xed\xa0\x80\xf0\x9f'; sleep 0.05; printf '\x91\x8d\x00z\xc3'`), masked: true, run: "r3" }));
        expect(stdout).toBe("a\ufffd\ufffdb\ufffd\ufffd\ufffd👍\0z\ufffd");
    });

    it("withholds everything from the first output that could not be masked, and still ends as the command does", async () => {
        for (const output of [() => ({ withheld: "gone" }), () => ({}), () => "broken", () => ({ output: 5 })]) {
            const { stdout, code } = await both(prepares({ argv: sh("echo SECRET one; sleep 0.4; echo two; exit 6"), masked: true, run: "r4" }, { output }));
            expect(stdout).toBe("\n[The rest of this command's output was withheld: the sandbox daemon could not be reached to mask it.]\n");
            expect(code).toBe(6);
        }
    });

    it("cuts a line too long to wait for at a space, never inside a word", async () => {
        for (const [script, length] of [
            ["head -c 300000 /dev/zero | tr '\\0' x", 300_000],
            ["for i in $(seq 40000); do printf 'word%s ' $i; done", 388_894],
            ["for i in $(seq 30000); do printf '👍żó '; done; echo; echo end", 150_005],
            ["for i in $(seq 9000); do printf 'line %s SECRET\\n' $i; done", 124_893],
        ] as const) {
            expect((await both(prepares({ argv: sh(script), masked: true, run: "r5" }))).stdout).toHaveLength(length);
        }
    });

    it("shows whole lines while the command runs on, and after it closed its output", async () => {
        // The command goes on only once the daemon has been given what it printed so far, so a shell that kept a line until
        // the end would leave it waiting.
        for (const shell of shells) {
            const [first, second] = [join(root, `${shell.name}-first`), join(root, `${shell.name}-second`)];
            const until = (file: string): string => `until [ -e '${file}' ]; do sleep 0.02; done`;
            const given: string[] = [];
            answer = prepares(
                { argv: sh(`echo first; ${until(first)}; echo second; exec >&- 2>&-; ${until(second)}; exit 2`), masked: true, run: "r6" },
                {
                    output: (output) => {
                        given.push(output);
                        writeFileSync(given.length === 1 ? first : second, "");
                        return { output };
                    },
                },
            );
            expect(await seen(shell, {})).toMatchObject({ stdout: "first\nsecond\n", code: 2 });
            expect(given).toEqual(["first\n", "second\n"]);
        }
    });

    it("runs nothing when no daemon listens", async () => {
        for (const shell of shells) {
            const elsewhere = join(root, `${shell.name}-alone`);
            await mkdir(elsewhere, { recursive: true });
            const path = join(elsewhere, "bash");
            if (shell.name === "native") {
                await copyFile(shell.path, path);
            } else {
                await writeFile(path, shellScript(join(elsewhere, "shell.sock"), "/usr/bin/env node"));
            }
            await chmod(path, 0o755);
            expect(await seen({ ...shell, path }, {})).toEqual({ stdout: "Not run: the sandbox daemon could not be reached to prepare this command.\n", stderr: "", code: 1, asked: [] });
        }
    });

    it("waits for a daemon as long as the file beside its socket says, and says it was not run past that", async () => {
        for (const { name, path: built } of shells) {
            const dir = join(root, `${name}-waits`);
            await mkdir(dir);
            const path = join(dir, "bash");
            await (name === "native" ? copyFile(built, path) : writeFile(path, shellScript(join(dir, "shell.sock"), process.env["NODE_BINARY"] ?? "/usr/bin/env node")));
            await chmod(path, 0o755);
            const shell = { name, dir, path };
            const notRun = { stdout: "Not run: the sandbox daemon could not be reached to prepare this command.\n", code: 1 };
            await writeFile(join(dir, "held"), "300");
            expect(await seen(shell, {})).toMatchObject(notRun);

            await writeFile(join(dir, "held"), "60000");
            answer = prepares({ argv: sh("echo SECRET"), masked: true, run: "r1" });
            // A daemon that goes with each call it was given, until another is there.
            let dropped = 0;
            const dying = createSocketServer((call) => {
                dropped += 1;
                call.destroy();
            });
            await new Promise<void>((settle) => dying.listen(join(dir, "shell.sock"), settle));
            const running = seen(shell, {});
            await waitFor(() => expect(dropped).toBeGreaterThan(1), { timeout: 10_000 });
            await new Promise((settle) => dying.close(settle));
            expect(asked).toEqual([]);
            servers.push(await listen(join(dir, "shell.sock")));
            expect({ name, ...(await running) }).toMatchObject({ name, stdout: "***\n", code: 0, asked: [{ path: "/prepare" }, { path: "/output" }, { path: "/done" }] });
        }
    });
});
