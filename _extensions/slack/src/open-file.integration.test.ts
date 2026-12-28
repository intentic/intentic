import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { requires } from "@intentic/testing/requires";

// The commands the Slack skill opens a file with, run as an agent's shell runs them, against a server standing where the
// credential gateway does: files.info under one address, Slack's file host under another.

const tools = requires(["bash", "curl", "jq"].every((tool) => Bun.which(tool) !== null), "bash, curl and jq on PATH");

const recipe = (): string => {
    const skill = readFileSync(new URL("../skills/slack/SKILL.md", import.meta.url), "utf8");
    const block = [...skill.matchAll(/```sh\n([\s\S]*?)```/gu)].map((match) => match[1] ?? "").find((each) => each.includes("/files.info"));
    if (block === undefined) {
        throw new Error("the Slack skill teaches no way to open a file");
    }
    return block;
};

const REPORT = "%PDF-1.7 the numbers";
const file = {
    id: "F7",
    name: "Q3/Q4 numbers.pdf",
    mimetype: "application/pdf",
    size: REPORT.length,
    url_private: "https://files.slack.com/files-pri/T1-F7/numbers.pdf",
    url_private_download: "https://files.slack.com/files-pri/T1-F7/download/numbers.pdf",
};

let dir: string;
let server: ReturnType<typeof Bun.serve> | undefined;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "slack-open-file-"));
});
afterEach(async () => {
    await server?.stop(true);
    await rm(dir, { recursive: true, force: true });
});

// Runs the recipe for F7 against `info` and `download`: the lines it printed, and what it asked of the server.
const open = async (info: object, download: () => Response = () => new Response(REPORT)) => {
    const asked: string[] = [];
    server = Bun.serve({
        port: 0,
        fetch: (request) => {
            const { pathname, search } = new URL(request.url);
            asked.push(`${pathname}${search} ${request.headers.get("authorization") ?? ""}`);
            return pathname.startsWith("/api/") ? Response.json(info) : download();
        },
    });
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const script = recipe().replace("<FILE_ID>", "F7").replaceAll("/tmp/", `${dir}/`);
    const env = { PATH: process.env["PATH"], SLACK_API_URL: `${origin}/api`, SLACK_FILES_URL: `${origin}/files`, SLACK_BOT_TOKEN: "placeholder" };
    // jq's own exit says there is nothing to download, which is an answer here and not a failure.
    const stdout = await promisify(execFile)("bash", ["-c", script], { env }).then(
        (done) => done.stdout,
        (error: { stdout: string }) => error.stdout,
    );
    return { lines: stdout.trim().split("\n"), asked };
};

test.skipIf(!tools.runs)(tools.title("a file is fetched through the gateway's address, whole and under its own name"), async () => {
    const { lines, asked } = await open({ ok: true, file });
    const saved = join(dir, "F7-Q3_Q4 numbers.pdf");
    expect(asked).toEqual(["/api/files.info?file=F7 Bearer placeholder", "/files/files-pri/T1-F7/download/numbers.pdf Bearer placeholder"]);
    expect(lines).toEqual([`{"ok":true,"error":null,"needed":null,"mimetype":"application/pdf","size":${String(REPORT.length)}}`, `200 ${String(REPORT.length)} ${saved}`]);
    expect(await readFile(saved, "utf8")).toBe(REPORT);
});

test.skipIf(!tools.runs)(tools.title("without the permission the answer names it, and nothing is downloaded"), async () => {
    const { lines, asked } = await open({ ok: false, error: "missing_scope", needed: "files:read", provided: "chat:write" });
    expect(lines).toEqual([`{"ok":false,"error":"missing_scope","needed":"files:read","mimetype":null,"size":null}`]);
    expect(asked).toHaveLength(1);
});

test.skipIf(!tools.runs)(tools.title("a sign-in page or a redirect in the file's place never reads as the file: its status or its size differs"), async () => {
    const page = "<!DOCTYPE html><title>Sign in to Slack</title>";
    const signIn = await open({ ok: true, file }, () => new Response(page, { headers: { "content-type": "text/html" } }));
    expect(signIn.lines.at(-1)).toStartWith(`200 ${String(page.length)} `);
    expect(page.length).not.toBe(file.size);
    await server?.stop(true);
    const redirected = await open({ ok: true, file }, () => new Response("Found", { status: 302, headers: { location: "https://acme.slack.com/?redir=x" } }));
    expect(redirected.lines.at(-1)).toStartWith("302 ");
    expect(redirected.asked).toHaveLength(2);
});

test.skipIf(!tools.runs)(tools.title("a file kept outside Slack is not asked of its own host with the card's credential"), async () => {
    const { asked } = await open({ ok: true, file: { id: "F7", name: "plan", is_external: true, url_private: "https://docs.example.com/plan" } });
    // The gateway's address stays in front, so the gateway is asked for an address it does not have, and no one else is.
    expect(asked[1]).toBe("/fileshttps://docs.example.com/plan Bearer placeholder");
});
