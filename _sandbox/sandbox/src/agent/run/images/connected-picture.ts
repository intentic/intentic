import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { readCappedBytes, readCappedText } from "@intentic/base/capped-read";
import { errorMessage, networkCodeOf } from "@intentic/base/errors";
import { z } from "zod";
import type { Services } from "../../../composition.js";
import { sniffImage } from "../../../browser/state/favicons.js";
import { type ConnectedModelAt, connectedModelAt } from "../../../endpoints/connected/connected-model.js";
import { endpointHeaders, isOpenRouter, versionedBase } from "../../../endpoints/endpoint-config.js";
import { refusalOf } from "../../../endpoints/server-refusal.js";
import { localTolerantFetch } from "../../../system/tls/local-tls.js";
import { recordRequest } from "../../../endpoints/connected/request-spend.js";
import type { SealedPicture } from "../sealed/sealed-request.js";
import type { ConnectionBackend } from "./image-backends.js";
import { MAX_IMAGE_BYTES, savePicture } from "./picture-file.js";
import type { PictureAsk } from "./picture-job.js";

/* A PICTURE FROM AN IMAGE MODEL ON A CONNECTION (2026-12-24): one request the daemon sends itself, since such a model runs
   no agent loop and answers a chat with a refusal. Two shapes cover what a connection can be:
   - OpenRouter: POST {base}/images, references inside the JSON as `input_references`, the price on the answer.
   - any other server speaking OpenAI's API: POST {base}/images/generations, or /images/edits as a form where there are
     references.
   What the model is told passes the privacy shield as any request the daemon sends itself does; a reference that shows
   personal data is not sent at all, since a picture can't be masked and still be the one asked about. */

// As long as a picture drawn by Codex may take (run/sealed/sealed-request.ts PICTURE_DEADLINE_MS): the slower models
// queue for a minute before they start.
const DEADLINE_MS = 5 * 60_000;
// Room for one picture in base64, a third longer than its bytes, and the JSON around it.
const MAX_ANSWER_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024 * 1024;

const AnswerSchema = z.object({
    data: z.array(z.object({ b64_json: z.string().nullish(), url: z.string().nullish() })).min(1),
    // OpenRouter's.
    usage: z.object({ cost: z.number().optional() }).nullish(),
});

export type ConnectedPictureDeps = Pick<Services, "capabilities" | "logger" | "privacyShield" | "usage" | "workspace">;

interface Reference {
    readonly name: string;
    readonly type: string;
    readonly bytes: Buffer<ArrayBuffer>;
}

// What a picture's own bytes say it is: its file extension and its type.
const kindOf = (bytes: Uint8Array): { readonly ext: string; readonly type: string } | undefined => {
    const kind = sniffImage(bytes);
    if (kind === undefined || kind === "ico" || kind === "bmp") {
        return undefined;
    }
    return { ext: kind === "jpeg" ? "jpg" : kind, type: kind === "svg" ? "image/svg+xml" : `image/${kind}` };
};

const referencesOf = async (services: ConnectedPictureDeps, at: ConnectedModelAt, provider: string, ask: PictureAsk): Promise<readonly Reference[]> =>
    await Promise.all(
        ask.references.map(async (path) => {
            const bytes = await readFile(path);
            const name = basename(path);
            if (!(await services.privacyShield.mayGoAsIs({ provider, conversationId: ask.conversationId, protocol: "image", what: { picture: bytes } }))) {
                throw new Error(`the privacy shield kept the reference ${name} from ${at.label}, so nothing was sent: draw without it, or on a provider the owner trusts`);
            }
            return { name, type: kindOf(bytes)?.type ?? "application/octet-stream", bytes };
        }),
    );

const openRouterRequest = (model: string, prompt: string, references: readonly Reference[]): { readonly path: string; readonly body: string } => ({
    path: "/images",
    body: JSON.stringify({
        model,
        prompt,
        ...(references.length === 0
            ? {}
            : {
                  input_references: references.map(({ type, bytes }) => ({
                      type: "image_url",
                      image_url: { url: `data:${type};base64,${bytes.toString("base64")}` },
                  })),
              }),
    }),
});

const editRequest = (model: string, prompt: string, references: readonly Reference[]): { readonly path: string; readonly body: FormData } => {
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    for (const { name, type, bytes } of references) {
        // One is `image` to every server; several are `image[]`, which only the models that take several read.
        form.append(references.length === 1 ? "image" : "image[]", new Blob([bytes], { type }), name);
    }
    return { path: "/images/edits", body: form };
};

const requestOf = (at: ConnectedModelAt, model: string, prompt: string, references: readonly Reference[]): { readonly path: string; readonly body: string | FormData } => {
    if (isOpenRouter(at.config)) {
        return openRouterRequest(model, prompt, references);
    }
    return references.length > 0 ? editRequest(model, prompt, references) : { path: "/images/generations", body: JSON.stringify({ model, prompt }) };
};

const reached = async (label: string, signal: AbortSignal, call: () => Promise<Response>): Promise<Response> => {
    try {
        return await call();
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(`${label} is not answering (${networkCodeOf(error) ?? errorMessage(error)})`, { cause: error });
    }
};

// A picture a server answered with a link to. Asked without the connection's key, which is for its API and not for
// wherever it keeps its files, and only where the link is encrypted or the connection's own.
const linkedPicture = async (at: ConnectedModelAt, url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<Uint8Array> => {
    const link = new URL(url);
    if (link.protocol !== "https:" && link.origin !== new URL(at.config.baseUrl).origin) {
        throw new Error(`${at.label} answered with a link this does not follow (${link.protocol}//${link.host})`);
    }
    const response = await reached(`${at.label}'s picture link`, signal, () => fetchImpl(link, { signal }));
    if (!response.ok) {
        throw new Error(`${at.label}'s picture link answered ${response.status}`);
    }
    const { bytes, truncated } = await readCappedBytes(response, MAX_IMAGE_BYTES);
    if (truncated) {
        throw new Error(`${at.label} made a picture over 32 MiB`);
    }
    return bytes;
};

// A name for the file: the model's own, then enough of an id that no two meet.
const fileName = (model: string, ext: string): string =>
    `${(model.split("/").at(-1) ?? "").replaceAll(/[^A-Za-z0-9_-]+/gu, "-").slice(0, 60) || "picture"}-${randomUUID().slice(0, 8)}.${ext}`;

/** One picture, asked of a connection's image model and filed with the others; a throw saying why there is none. */
export const drawOnConnection = async (
    services: ConnectedPictureDeps,
    { provider, model }: ConnectionBackend,
    ask: PictureAsk,
    stop: AbortSignal,
    fetchImpl: typeof fetch = localTolerantFetch,
): Promise<SealedPicture> => {
    const at = await connectedModelAt(services, provider);
    if (at === undefined) {
        throw new Error("that connection is no longer here");
    }
    const [references, { prompt }] = await Promise.all([
        referencesOf(services, at, provider, ask),
        services.privacyShield.seal({ provider, harness: "native", conversationId: ask.conversationId, prompt: ask.prompt.trim(), direct: true }),
    ]);
    const signal = AbortSignal.any([stop, AbortSignal.timeout(DEADLINE_MS)]);
    const { path, body } = requestOf(at, model, prompt, references);
    const from = Date.now();
    const response = await reached(at.label, signal, () =>
        fetchImpl(`${versionedBase(at.config.baseUrl)}${path}`, {
            method: "POST",
            headers: { ...endpointHeaders(at.config), ...(typeof body === "string" ? { "content-type": "application/json" } : {}) },
            body,
            signal,
        }),
    );
    const { text, truncated } = await readCappedText(response, MAX_ANSWER_BYTES);
    if (!response.ok) {
        throw new Error(refusalOf(response.status, text));
    }
    if (truncated) {
        throw new Error(`${at.label} made a picture over 32 MiB`);
    }
    // allow(silent-catch): an answer that is not JSON is one without a picture, which is said below.
    const answer = AnswerSchema.safeParse(await new Response(text).json().catch(() => undefined));
    if (!answer.success) {
        throw new Error(`${at.label} answered without a picture`);
    }
    // Paid for from here on, whatever becomes of the picture.
    void recordRequest(services, {
        provider,
        model,
        job: "image",
        conversationId: ask.conversationId,
        durationMs: Date.now() - from,
        costUsd: answer.data.usage?.cost,
    });
    const pictures: string[] = [];
    for (const { b64_json: encoded, url } of answer.data.data) {
        const bytes =
            typeof encoded === "string"
                ? Buffer.from(encoded.replace(/^data:[^,]*,/u, ""), "base64")
                : typeof url === "string"
                  ? await linkedPicture(at, url, signal, fetchImpl)
                  : new Uint8Array();
        const kind = kindOf(bytes);
        if (kind === undefined) {
            throw new Error(`${at.label} answered with something that is no picture`);
        }
        pictures.push(await savePicture(services.workspace.root, fileName(model, kind.ext), bytes));
    }
    return { text: "", pictures };
};
