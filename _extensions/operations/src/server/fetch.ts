import { errorMessage } from "@intentic/base/errors";

/* ONE READ OF AN ADDRESS SOMEBODY ELSE ANSWERS: bounded in time and size, and never thrown. */

const TIMEOUT_MS = 15_000;
const BODY_MOST = 512 * 1024;

export interface Answered {
    readonly status: number;
    // The body when it is JSON.
    readonly json?: ReturnType<typeof JSON.parse>;
}
export interface Unreachable {
    readonly unreachable: string;
}

const bodyOf = async (response: Response): Promise<string | undefined> => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > BODY_MOST) {
            return undefined;
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString(`utf8`);
};

export const read = async (url: string, headers: Readonly<Record<string, string>> = {}): Promise<Answered | Unreachable> => {
    try {
        const response = await fetch(url, { headers: { accept: `application/json`, "user-agent": `intentic-sandbox`, "cache-control": `no-cache`, ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        const body = await bodyOf(response);
        try {
            return { status: response.status, json: body === undefined ? undefined : JSON.parse(body) };
        } catch {
            return { status: response.status };
        }
    } catch (error) {
        return { unreachable: errorMessage(error) };
    }
};
