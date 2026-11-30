import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { errorMessage } from "@intentic/base/errors";
import type { Graded } from "./agent-tasks.js";
import { FIXTURE_TASKS, fixtureTask, type FixtureUrls, loginForm, type Submission, SubmissionSchema, UPLOAD_CONTENT, UPLOAD_NAME, welcome } from "./browser-fixture-tasks.js";

// The local site the browser tasks run on: every task's pages, served over http on 127.0.0.1 (the browser tools refuse
// file://), and a record of what each page reported. A task is done when its page reported something its check
// accepts, so grading reads this record and nothing the agent says. The same server answers on `localhost` too, a
// different origin, which is what puts the iframe task's form in a cross-origin frame.

export interface Completion {
    readonly task: string;
    readonly ok: boolean;
    readonly detail: string;
    readonly at: number;
}

export interface FixtureSite {
    readonly urls: FixtureUrls;
    // Where a task starts.
    readonly url: (task: string) => string;
    // Everything a task's pages reported, in order.
    readonly completions: (task: string) => readonly Completion[];
    readonly grade: (task: string) => Graded;
    readonly close: () => Promise<void>;
}

/** Writes the file the upload task hands the agent into `dir` (one the browser may read), and answers its path. */
export const writeUploadFile = async (dir: string): Promise<string> => {
    await mkdir(dir, { recursive: true });
    const path = join(dir, UPLOAD_NAME);
    await writeFile(path, UPLOAD_CONTENT);
    return path;
};

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
};

/** The first file a multipart body carries, as a submission: its name and its text. */
export const uploadedFile = (contentType: string | undefined, body: Buffer): Submission => {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType ?? "");
    const boundary = match?.[1] ?? match?.[2];
    if (boundary === undefined) {
        return { filename: null, content: null };
    }
    for (const part of body.toString("latin1").split(`--${boundary}`)) {
        const split = part.indexOf("\r\n\r\n");
        const filename = /filename="([^"]*)"/.exec(part.slice(0, split))?.[1];
        if (split !== -1 && filename !== undefined) {
            const content = Buffer.from(part.slice(split + 4).replace(/\r\n$/, ""), "latin1").toString("utf8");
            return { filename, content };
        }
    }
    return { filename: null, content: null };
};

const send = (response: ServerResponse, status: number, type: string, body: string): void => {
    response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
    response.end(body);
};

const ACCEPTED = "Thanks, that went through.";
const NOT_ACCEPTED = "That was not accepted.";

/** Starts the site on a free port; close it when the run is over. */
export const startFixtureSite = async (options: { readonly uploadFile: string }): Promise<FixtureSite> => {
    const token = randomUUID();
    const record: Completion[] = [];
    let pages = new Map<string, string>();

    const judge = (task: string, submission: Submission): boolean => {
        const verdict = fixtureTask(task).check(submission, token);
        record.push({ task, ok: verdict.ok, detail: verdict.detail, at: Date.now() });
        return verdict.ok;
    };

    const post = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
        const body = await readBody(request);
        if (path === "/login") {
            const fields = Object.fromEntries(new URLSearchParams(body.toString("utf8")));
            send(response, 200, "text/html", judge("login", fields) ? welcome() : loginForm("Wrong username or password."));
            return;
        }
        if (path === "/upload") {
            send(response, 200, "text/plain", judge("upload", uploadedFile(request.headers["content-type"], body)) ? ACCEPTED : NOT_ACCEPTED);
            return;
        }
        const task = /^\/done\/([\w-]+)$/.exec(path)?.[1];
        const submission = SubmissionSchema.safeParse(JSON.parse(body.toString("utf8") || "null"));
        if (task === undefined || !FIXTURE_TASKS.some((each) => each.id === task) || !submission.success) {
            send(response, 400, "text/plain", "not a report this site takes");
            return;
        }
        send(response, 200, "text/plain", judge(task, submission.data) ? ACCEPTED : NOT_ACCEPTED);
    };

    const handler = (request: IncomingMessage, response: ServerResponse): void => {
        const path = new URL(request.url ?? "/", "http://fixture").pathname;
        if (request.method === "POST") {
            post(request, response, path).catch((error: Error) => send(response, 500, "text/plain", errorMessage(error)));
            return;
        }
        const html = pages.get(path);
        // No icon: a 404 for it would put an error in every page's console, which every answer then reports.
        if (path === "/favicon.ico") {
            response.writeHead(204).end();
            return;
        }
        if (html === undefined) {
            send(response, 404, "text/plain", "no such page");
            return;
        }
        send(response, 200, "text/html", html);
    };
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = z.object({ port: z.number() }).parse(server.address());
    // `localhost` on [::1] as well, on the same port: Chromium tries it first, and a refusal there cost the iframe's
    // report seconds before it fell back to 127.0.0.1. A machine without IPv6 keeps the one listener.
    const loopback6 = createServer(handler);
    const listening6 = await new Promise<boolean>((resolve) => {
        loopback6.once("error", () => resolve(false));
        loopback6.listen(port, "::1", () => resolve(true));
    });
    const urls: FixtureUrls = { origin: `http://127.0.0.1:${port}`, crossOrigin: `http://localhost:${port}`, uploadFile: options.uploadFile };
    pages = new Map(FIXTURE_TASKS.flatMap((task) => Object.entries(task.pages(urls, token))));

    const completions = (task: string): readonly Completion[] => record.filter((entry) => entry.task === task);
    return {
        urls,
        url: (task) => `${urls.origin}${fixtureTask(task).path}`,
        completions,
        grade: (task) => {
            const reported = completions(task);
            const done = reported.find((entry) => entry.ok);
            if (done !== undefined) {
                return { solved: true, score: 1, detail: `done: ${done.detail}${reported.length > 1 ? ` (after ${reported.length - 1} rejected)` : ""}` };
            }
            return { solved: false, score: 0, detail: reported.length === 0 ? "the page never reported" : `${reported.length} rejected, last: ${reported.at(-1)?.detail ?? ""}` };
        },
        close: async () => {
            if (listening6) {
                await new Promise<void>((resolve) => loopback6.close(() => resolve()));
            }
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
};
