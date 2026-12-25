import type { z } from "zod";
import type { ExtensionServerApi } from "./server.js";

// One call to one of the daemon's doors, as every reach of the backend api makes it: a JSON body posted under the
// extension's token, and an answer read by the contract's schema or the daemon's refusal as an error naming the route.

export type DaemonRequest = ExtensionServerApi["daemon"]["request"];

// A value the body's JSON leaves out where it is undefined.
export const postJson = (request: DaemonRequest, path: string, body: object, signal?: AbortSignal): Promise<Response> =>
    request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: signal ?? null });

// The start of what the daemon said, for a log line or an error.
export const wordsOf = async (answered: Response): Promise<string> => (await answered.text()).slice(0, 300);

// `door` is the call as the error names it ("POST /extension/exec").
export const answerOf = async <S extends z.ZodType>(schema: S, answered: Response, door: string): Promise<z.output<S>> => {
    await accepted(answered, door);
    return schema.parse(await answered.json());
};

export const accepted = async (answered: Response, door: string): Promise<void> => {
    if (!answered.ok) {
        throw new Error(`daemon answered ${answered.status} for ${door}: ${await wordsOf(answered)}`);
    }
};
