import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LinkExecSchema } from "@intentic/sandbox-contract/schemas/links";
import { createOperator, type OperatePlace, readAnswerOf } from "../link-operate.js";

// Operating this sandbox as a contact, past the grant (the calls door's own: s2s/tests/s2s-calls.integration.test.ts): its
// commands, reads and writes run where a person's shell runs, here the workspace root, or the jail `place` names, and each
// command is the contact's that started it alone.

const quiet = { info: () => undefined, warn: () => undefined };
const HOME = { id: "c-home", label: "home" };
const OTHER = { id: "c-other", label: "other" };
const heard = new AbortController().signal;

const taking = (place: () => Promise<OperatePlace> = async () => ({ jailed: false })) => {
    const root = join(mkdtempSync(join(tmpdir(), "operate-")), "work");
    mkdirSync(root);
    const operator = createOperator({ logger: quiet, root, place });
    const exec = (command: string, over: { readonly cwd?: string; readonly timeoutS?: number; readonly waitS?: number } = {}) =>
        operator.exec(HOME, LinkExecSchema.parse({ command, waitS: 10, ...over }), heard);
    return { operator, exec, root };
};

// The id of a command that was taken.
const startedAs = (answer: Awaited<ReturnType<ReturnType<typeof taking>["exec"]>>): string => {
    if (answer.status !== 200) {
        throw new Error(answer.body.error);
    }
    return answer.body.id;
};

test("a command runs in the workspace root, or where it names, and answers its streams and exit", async () => {
    const { exec, root } = taking();
    expect(await exec("pwd; echo out; echo err >&2; exit 3")).toMatchObject({
        status: 200,
        body: { state: "exited", exitCode: 3, stdout: `${root}\nout\n`, stderr: "err\n", jailed: false, cwd: root, truncated: false },
    });
    mkdirSync(join(root, "sub"));
    expect(await exec("pwd", { cwd: "sub" })).toMatchObject({ body: { stdout: `${join(root, "sub")}\n` } });
});

test("a long command is read again until it ends, only by the contact that started it, and may be stopped or time out", async () => {
    const { operator, exec } = taking();
    const started = await exec("sleep 1; echo done", { waitS: 0 });
    expect(started).toMatchObject({ body: { state: "running", stdout: "" } });
    const id = startedAs(started);
    expect(await operator.status(OTHER, id, 0, heard)).toMatchObject({ status: 404 });
    expect(await operator.stop(OTHER, id, heard)).toMatchObject({ status: 404 });
    expect(await operator.status(HOME, id, 10, heard)).toMatchObject({ body: { state: "exited", exitCode: 0, stdout: "done\n" } });

    expect(await operator.stop(HOME, startedAs(await exec("sleep 30", { waitS: 0 })), heard)).toMatchObject({ body: { state: "stopped" } });
    expect(await exec("sleep 30", { timeoutS: 1 })).toMatchObject({ body: { state: "timeout" } });
});

test("a file is written whole, its folders made, and read back by lines; a directory is listed; a missing path says so", async () => {
    const { operator, root } = taking();
    const path = join(root, "notes", "a.txt");
    expect(await operator.write(HOME, { path: "notes/a.txt", content: "one\ntwo\nthree\n" })).toEqual({ status: 200, body: { path, bytes: 14, jailed: false } });
    expect(readFileSync(path, "utf8")).toBe("one\ntwo\nthree\n");
    expect(await operator.read(HOME, { path: "notes/a.txt", offset: 2, limit: 1 })).toEqual({
        status: 200,
        body: { path, kind: "file", content: "two\n", bytes: 14, lines: 3, truncated: true, jailed: false },
    });
    expect(await operator.read(HOME, { path })).toMatchObject({ body: { content: "one\ntwo\nthree\n", truncated: false } });
    expect(await operator.read(HOME, { path: "notes" })).toMatchObject({ body: { kind: "directory", content: expect.stringContaining("a.txt") } });
    expect(await operator.read(HOME, { path: "nowhere" })).toMatchObject({ status: 404, body: { error: expect.stringContaining("no such file") } });
});

test("while the jail is wanted every operation runs through it, and a jail that cannot be built refuses rather than run as root", async () => {
    // A stand-in for bwrap: it marks the environment and enters the directory, which is what the operator may rely on.
    const jailed = taking(async () => ({ jailed: true, argv: (cwd, command) => ["env", "OPERATE_JAILED=1", "sh", "-c", 'cd "$0" && exec "$@"', cwd, ...command] }));
    expect(await jailed.exec("echo $OPERATE_JAILED; pwd")).toMatchObject({ body: { state: "exited", stdout: `1\n${jailed.root}\n`, jailed: true } });
    expect(await jailed.operator.write(HOME, { path: "j.txt", content: "x" })).toMatchObject({ body: { jailed: true } });
    expect(await jailed.operator.read(HOME, { path: "j.txt" })).toMatchObject({ body: { content: "x", jailed: true } });

    const unbuilt = taking(async () => ({ refused: "this sandbox cannot build the jail" }));
    expect(await unbuilt.exec("id")).toEqual({ status: 503, body: { error: "this sandbox cannot build the jail" } });
    expect(await unbuilt.operator.read(HOME, { path: "." })).toMatchObject({ status: 503 });
    expect(await unbuilt.operator.write(HOME, { path: "x", content: "y" })).toMatchObject({ status: 503 });
});

test("one contact runs a bounded number of commands at once; another's are counted apart", async () => {
    const { operator, exec } = taking();
    const ids = await Promise.all(Array.from({ length: 8 }, async () => startedAs(await exec("sleep 30", { waitS: 0 }))));
    try {
        expect(await exec("true")).toMatchObject({ status: 429, body: { error: expect.stringContaining("already runs 8 commands") } });
        expect(await operator.exec(OTHER, LinkExecSchema.parse({ command: "true", waitS: 10 }), heard)).toMatchObject({ body: { state: "exited", exitCode: 0 } });
    } finally {
        await Promise.all(ids.map((id) => operator.stop(HOME, id, heard)));
    }
});

test("a read that is not text answers no content, and says so", () => {
    expect(readAnswerOf("/work/a.bin", { stdout: "F 3 0\n\u0000\u0001\u0002", truncated: false }, false, { start: 1, count: 10 })).toEqual({
        path: "/work/a.bin",
        kind: "file",
        content: "",
        bytes: 3,
        lines: 0,
        binary: true,
        truncated: false,
        jailed: false,
    });
});
