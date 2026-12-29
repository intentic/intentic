import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { retry, type RetryOptions } from "@intentic/base/async";
import { WEBEXT_MEDIA_NAME_HEADER, WEBEXT_MEDIA_SOURCE_HEADER, webextDownloadUrl } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import type { S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import type { SendTarget } from "@intentic/sandbox-contract/schemas/sends";
import { type WebExtDownloadAnswer, WebExtDownloadAnswerSchema } from "@intentic/sandbox-contract/schemas/webext";
import { opt } from "../opt.js";
import { goingAhead, type LargeFiles } from "../s2s/messages/large-files.js";
import type { Carried } from "../s2s/messages/send-message.js";
import type { StoredOne } from "../s2s/messages/threads-store.js";
import { statePath } from "../state-paths.js";
import { leavesRoom } from "../store/disk-room.js";
import { landDownload, NAME_TAKEN, namesFor } from "../workspace/downloads/landing.js";
import { type SendEnd, SendFailed, type SendProgress } from "./jobs.js";
import type { OpenedSource } from "./sources.js";

// WHERE A SEND PUTS ITS FILES: this sandbox's Downloads, another of the person's sandboxes' (its door for a file sent
// there, webext/sent-download.ts, on the pass its editor minted), or a contact's message, whose large files go ahead of it.

// The bytes of each source in turn, counted together, and each held to the length it was opened with: a file that changed
// while it was read is not the file somebody sent.
const counted = (progress: SendProgress) => {
    let moved = 0;
    return async function* (source: OpenedSource): AsyncGenerator<Uint8Array> {
        let read = 0;
        for await (const bytes of source.bytes(progress.signal)) {
            progress.signal.throwIfAborted();
            read += bytes.byteLength;
            if (read > source.size) {
                break;
            }
            moved += bytes.byteLength;
            progress.moved(moved);
            yield bytes;
        }
        if (read !== source.size) {
            throw new SendFailed(`${source.name} changed while it was being sent. Send it again.`);
        }
    };
};

const totalOf = (sources: readonly OpenedSource[]): number => sources.reduce((sum, source) => sum + source.size, 0);
const NO_ROOM = "There is not enough free disk space in this sandbox.";

/** Into this sandbox's own Downloads, or the folder each belongs in; `stays` for a sender who may put files nowhere else. */
export const sendHere = async (root: string, sources: readonly OpenedSource[], progress: SendProgress, stays = false): Promise<SendEnd> => {
    const reading = counted(progress);
    const paths: string[] = [];
    for (const source of sources) {
        const file = statePath(root, ".intentic/local/browser/", "sends.staged", randomUUID());
        await mkdir(dirname(file), { recursive: true });
        if (!(await leavesRoom(dirname(file), source.size))) {
            throw new SendFailed(NO_ROOM);
        }
        try {
            await pipeline(Readable.from(reading(source)), createWriteStream(file), { signal: progress.signal });
            const path = await landDownload(root, {
                file,
                name: source.name,
                size: source.size,
                from: source.from ?? { kind: "sandbox" },
                ...opt("message", source.message),
                stays,
            });
            if (path === undefined) {
                throw new SendFailed(NAME_TAKEN);
            }
            paths.push(path);
        } finally {
            await rm(file, { force: true });
        }
    }
    return { paths };
};

// A part is held whole while it goes, so one the way dropped is sent again from memory; and it is short enough that no
// proxy on the way refuses it or times it out.
const PART_BYTES = 8 * 1024 * 1024;
const PART_TIMEOUT_MS = 5 * 60_000;
const TRIES = 6;
const WAIT_MS = [500, 1500, 4000, 10_000, 20_000] as const;

async function* inParts(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    let pending: Uint8Array[] = [];
    let held = 0;
    for await (const piece of source) {
        for (let at = 0; at < piece.byteLength;) {
            const taken = piece.subarray(at, at + PART_BYTES - held);
            pending.push(taken);
            held += taken.byteLength;
            at += taken.byteLength;
            if (held === PART_BYTES) {
                yield new Uint8Array(Buffer.concat(pending));
                pending = [];
                held = 0;
            }
        }
    }
    if (held > 0) {
        yield new Uint8Array(Buffer.concat(pending));
    }
}

export interface SandboxWay {
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
    // Why a host is no address files are sent to; undefined for one that is.
    readonly hostProblem: (host: string) => string | undefined;
    // What this sandbox calls itself, for the other's list of what arrived.
    readonly sender: () => Promise<string>;
    // The wait before a part is sent again, for a test that sits none out.
    readonly wait?: RetryOptions["wait"];
}

const worthAnotherTry = (status: number): boolean => status === 408 || status === 425 || status === 429 || status >= 500;
const UNREACHED = "That sandbox did not answer. Open it to start it, then send again.";
const TOO_OLD = "That sandbox is on a version that takes no files yet. Update it, then send again.";

type Taken = Extract<WebExtDownloadAnswer, { ok: true }>;

const postPart = async (
    way: SandboxWay,
    url: string,
    headers: Record<string, string>,
    part: Uint8Array<ArrayBuffer>,
    signal: AbortSignal,
): Promise<Taken> => {
    // A refusal is answered, not thrown: only what may pass is worth another try.
    const post = async (): Promise<Taken | SendFailed> => {
        // a dropped connection is one more try, as an answer of the way's own is; the person's stop is not.
        const response = await way
            .fetch(url, {
                method: "POST",
                headers,
                body: part,
                redirect: "error",
                signal: AbortSignal.any([signal, AbortSignal.timeout(PART_TIMEOUT_MS)]),
            })
            .catch(() => undefined);
        signal.throwIfAborted();
        // what is no JSON is the way's own page.
        const answer = response === undefined ? undefined : WebExtDownloadAnswerSchema.safeParse(await response.json().catch(() => undefined)).data;
        if (answer?.ok === true) {
            return answer;
        }
        if (response === undefined || worthAnotherTry(response.status)) {
            throw new SendFailed(answer?.message ?? UNREACHED);
        }
        return new SendFailed(
            answer?.message ??
                (response.status === 404 ? TOO_OLD : response.status === 401 ? "That sandbox no longer takes this. Send it again." : UNREACHED),
        );
    };
    const taken = await retry(post, { attempts: TRIES, delayMs: (tries) => WAIT_MS[tries - 1] ?? 20_000, signal, wait: way.wait });
    if (taken instanceof SendFailed) {
        throw taken;
    }
    return taken;
};

/** Why a sandbox's address is none this sandbox sends to; undefined for one that is. */
export const addressProblem = (way: Pick<SandboxWay, "hostProblem">, url: string): string | undefined => {
    const { host, protocol } = new URL(url);
    const problem = way.hostProblem(host);
    return problem !== undefined
        ? `${host} cannot be reached from here: ${problem}`
        : protocol === "https:" || protocol === "http:"
          ? undefined
          : `${url} is no sandbox's address`;
};

/** Into the Downloads of another of the person's sandboxes. */
export const sendToSandbox = async (
    way: SandboxWay,
    to: Extract<SendTarget, { kind: "sandbox" }>,
    sources: readonly OpenedSource[],
    progress: SendProgress,
): Promise<SendEnd> => {
    const reading = counted(progress);
    const sender = encodeURIComponent((await way.sender()).slice(0, 120));
    const paths: string[] = [];
    for (const [at, source] of sources.entries()) {
        const pass = to.passes[at];
        if (pass === undefined) {
            throw new SendFailed("That sandbox gave no pass for every file. Send them again.");
        }
        const headers = {
            authorization: `Bearer ${pass.pass}`,
            [WEBEXT_MEDIA_NAME_HEADER]: encodeURIComponent(source.name),
            [WEBEXT_MEDIA_SOURCE_HEADER]: sender,
            "content-type": "application/octet-stream",
        };
        const urlAt = (offset: number): string => webextDownloadUrl(to.url, { upload: pass.upload, offset, total: source.size });
        let sent = 0;
        let path: string | undefined;
        for await (const part of inParts(reading(source))) {
            path = (await postPart(way, urlAt(sent), headers, part, progress.signal)).path;
            sent += part.byteLength;
        }
        // An empty file is one empty part.
        path ??= source.size === 0 ? (await postPart(way, urlAt(0), headers, new Uint8Array(), progress.signal)).path : undefined;
        if (path === undefined) {
            throw new SendFailed(`${source.name} did not arrive whole. Send it again.`);
        }
        paths.push(path);
    }
    return { paths };
};

export interface ContactWay {
    readonly large: Pick<LargeFiles, "take" | "remove">;
    readonly historyRoot: string;
    readonly now: () => number;
    readonly send: (to: Extract<SendTarget, { kind: "contact" }>, carried: Carried) => Promise<S2sMessageSendOutcome>;
}

// Two files of one name are two files: the later is numbered, as it would be in a folder.
const named = (sources: readonly OpenedSource[]): string[] => {
    const taken = new Set<string>();
    return sources.map(({ name }) => {
        const free = [...namesFor(name)].find((candidate) => !taken.has(candidate)) ?? name;
        taken.add(free);
        return free;
    });
};

const wholeOf = async (bytes: AsyncIterable<Uint8Array>): Promise<Buffer> => {
    const parts: Uint8Array[] = [];
    for await (const part of bytes) {
        parts.push(part);
    }
    return Buffer.concat(parts);
};

/** To a contact, as a message: filed here with its files, and on its way when this answers. */
export const sendToContact = async (
    way: ContactWay,
    to: Extract<SendTarget, { kind: "contact" }>,
    sources: readonly OpenedSource[],
    progress: SendProgress,
): Promise<SendEnd> => {
    const reading = counted(progress);
    const names = named(sources);
    progress.named(names);
    const id = uuidv7(way.now());
    const ahead = goingAhead(sources);
    const files: StoredOne[] = [];
    let large = 0;
    if (ahead.size > 0 && !(await leavesRoom(way.historyRoot, totalOf([...ahead])))) {
        throw new SendFailed(NO_ROOM);
    }
    try {
        for (const [at, source] of sources.entries()) {
            const name = names[at] ?? source.name;
            if (ahead.has(source)) {
                await way.large.take({ contact: to.contact, message: id, file: large }, reading(source));
                files.push({ name, size: source.size, large });
                large += 1;
            } else {
                files.push({ name, bytes: await wholeOf(reading(source)) });
            }
        }
        progress.signal.throwIfAborted();
        const outcome = await way.send(to, { id, files });
        if (outcome.state !== "queued") {
            throw new SendFailed(outcome.reason);
        }
        return { message: { id: outcome.id, thread: outcome.thread } };
    } catch (error) {
        await way.large.remove(to.contact, id);
        throw error;
    }
};
