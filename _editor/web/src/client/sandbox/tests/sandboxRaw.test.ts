// The one door to the daemon's plain-JSON routes: a call is its contract key, so the path, the body and the answer's
// schema all come from the route table, and a route that needs a value in its path cannot be called without it.
import { resetSandboxScope } from "@intentic/extension-api";
import { ZodError } from "zod";

const sandboxJson = jest.fn<(path: string, init?: RequestInit) => Promise<object>>();
const sandboxUpload = jest.fn<(path: string, body: Blob, options?: object) => Promise<void>>();
jest.doMock(`../sandboxClient`, () => ({
    sandboxJson: (path: string, init?: RequestInit) => sandboxJson(path, init),
    sandboxUpload: (path: string, body: Blob, options?: object) => sandboxUpload(path, body, options),
}));

const { sandboxRaw } = await import(`../sandboxRaw`);
await import(`../sandboxRawUpload`);
const { setDaemonRoutes } = await import(`../useDaemonRoutes`);

// The call as the client received it: its path, and the init when there was one.
const sent = (): readonly [string, RequestInit | undefined] => {
    const [path, init] = sandboxJson.mock.calls.at(-1) ?? [``, undefined];
    return [path, init];
};

// What `GET /system/sync/changes` answers.
const CHANGES = { epoch: `run-1`, generation: 3 };

beforeEach(() => {
    sandboxJson.mockReset();
    sandboxUpload.mockReset();
    // What one test said the daemon serves is not evidence for the next: an unknown surface is every route assumed.
    resetSandboxScope();
});

describe(`sandboxRaw`, () => {
    it(`fills a route's {param} as one encoded path segment`, async () => {
        sandboxJson.mockResolvedValue({ ok: true });
        await sandboxRaw(`GET /fleet/{handle}/bundle`, { params: { handle: `my laptop/1` } }).catch(() => undefined);
        expect(sent()[0]).toBe(`/fleet/my%20laptop%2F1/bundle`);
    });

    it(`appends the query, beside the bytes a route takes`, async () => {
        sandboxJson.mockResolvedValue({ text: `hi` });
        const wav = new Blob([`wav`]);
        await sandboxRaw(`POST /speech/transcribe`, { query: { lang: `pl PL` }, input: wav });
        expect(sent()).toEqual([`/speech/transcribe?lang=pl+PL`, { method: `POST`, body: wav }]);
    });

    it(`sends a JSON input under its content type, beside any header the route reads by name`, async () => {
        sandboxJson.mockResolvedValue({ skip: [] });
        await sandboxRaw(`POST /workspace/upload-diff`, { input: { files: [] }, headers: { "x-intentic-base-hash": `abc` } });
        expect(sent()).toEqual([
            `/workspace/upload-diff`,
            { method: `POST`, headers: { "content-type": `application/json`, "x-intentic-base-hash": `abc` }, body: JSON.stringify({ files: [] }) },
        ]);
    });

    it(`refuses an answer the route's own schema does not accept, so a shape drift is an error and not a cast`, async () => {
        sandboxJson.mockResolvedValue({ ...CHANGES, generation: `none` });
        await expect(sandboxRaw(`GET /system/sync/changes`)).rejects.toBeInstanceOf(ZodError);
    });

    // What a daemon older than this page used to answer here was a bare 404, which reached the reader as "the request
    // failed (404)" over a card that looked broken. The hello says which of these routes it serves, so the call is
    // refused here with the gap named, in the words a missing procedure gets.
    it(`refuses a route the daemon has said it doesn't serve, naming the gap instead of 404ing`, async () => {
        const { RAW_ROUTE_NAMES } = await import(`@intentic/sandbox-contract`);
        setDaemonRoutes(undefined, undefined, undefined, { rawRoutes: RAW_ROUTE_NAMES.filter((name) => name !== `GET /system/sync/changes`) });
        await expect(sandboxRaw(`GET /system/sync/changes`)).rejects.toThrow(`This sandbox is too old for this part of the app (Terminals and devices: GET /system/sync/changes).`);
        expect(sandboxJson).not.toHaveBeenCalled();
    });

    it(`cannot name a route with a {param} without its value`, async () => {
        sandboxJson.mockResolvedValue({ ok: true });
        // @ts-expect-error a route with a {param} takes `params`; the compiler refuses the call that leaves it out
        await expect(sandboxRaw(`GET /fleet/{handle}/bundle`)).rejects.toThrow(`needs a value for {handle}`);
        // @ts-expect-error and one that names another route's value
        await expect(sandboxRaw(`GET /fleet/{handle}/bundle`, { params: { machine: `x` } })).rejects.toThrow(`needs a value for {handle}`);
    });
});
