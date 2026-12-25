import type { AppAsk } from "@intentic/sandbox-contract/text/document-app";
import { scopeFields, type ViewScope } from "../../../../../app/workspaceScope";
import { sandboxRaw } from "../../../../../client/sandbox/sandboxRaw";
import { SandboxHttpError } from "../../../../../client/sandbox/sandboxHttpError";
import { readFileWindow } from "../../../../../models/workspace/files/fileWindow";
import type { Done } from "./runApp";

// What an app asked for, done for it: by its reader's own session, in the copy of the workspace its conversation works in,
// and at a site with nothing of the reader's (no cookie, no referrer). Whether it may is decided before (runApp.ts).

const ANSWER_MAX_BYTES = 4 * 1024 * 1024;

/** A site's answer as text, let go of past what an app is given. */
const textOf = async (answer: Response): Promise<string | undefined> => {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    const reader = answer.body?.getReader();
    for (let read = await reader?.read(); read?.value !== undefined; read = await reader?.read()) {
        size += read.value.byteLength;
        if (size > ANSWER_MAX_BYTES) {
            await reader?.cancel();
            return undefined;
        }
        parts.push(read.value);
    }
    return new Blob(parts).text();
};

const send = async (ask: Extract<AppAsk, { readonly get: string } | { readonly post: string }>, signal: AbortSignal): Promise<Done> => {
    const [address, said]: [string, RequestInit] =
        `get` in ask ? [ask.get, {}] : [ask.post, { method: `POST`, body: ask.body, headers: { "content-type": ask.type ?? `application/json` } }];
    // A redirect would be to a site its reader never heard of.
    const answer = await fetch(address, {
        ...said,
        signal,
        credentials: `omit`,
        referrerPolicy: `no-referrer`,
        redirect: `error`,
        cache: `no-store`,
    });
    const text = answer.ok ? await textOf(answer) : undefined;
    return text === undefined ? { why: answer.status === 404 ? `missing` : `failed` } : { text };
};

export const appDoors =
    (scope: () => ViewScope) =>
    async (ask: AppAsk, signal: AbortSignal): Promise<Done> => {
        try {
            if (`read` in ask) {
                const file = await readFileWindow(ask.read, { scope: scope(), signal });
                if (!file.present) {
                    return { why: `missing` };
                }
                // Part of a file would read as all of it, and what is no text as text that was changed.
                return file.bytes < file.size || file.lossy === true ? { why: `failed` } : { text: file.content };
            }
            if (`write` in ask) {
                await sandboxRaw(`POST /workspace/upload`, { query: { path: ask.write, ...scopeFields(scope()) }, input: ask.text, signal });
                return { text: `` };
            }
            return await send(ask, signal);
        } catch (error) {
            // allow(silent-catch): the app is told, and says so on its own screen.
            return { why: error instanceof SandboxHttpError && error.status === 404 ? `missing` : `failed` };
        }
    };
