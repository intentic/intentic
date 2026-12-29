import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { AsIsRequest, SealedRequest } from "../../../privacy/privacy-shield.js";
import { type ConnectedPictureDeps, drawOnConnection } from "./connected-picture.js";
import { IMAGEGEN } from "../../../browser/cast/media-shelf.js";
import type { PictureAsk } from "./picture-job.js";

// One picture asked of a connection's image model, against a server that is a function: what each kind of server is sent,
// what comes back as a file, what the shield keeps, and what lands in the ledger.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]);
const MODEL = "black-forest-labs/flux.2-pro";
const stop = new AbortController().signal;

type Spent = Parameters<ConnectedPictureDeps["usage"]["record"]>[0];

const card = (id: string, baseUrl: string): Capability =>
    unstubbed<Capability>("capability", { id, kind: "endpoint", config: { baseUrl, protocol: "openai", apiKey: "key-1" } } as Partial<Capability>);
const CARDS = [card("openrouter", "https://openrouter.ai/api/v1"), card("studio", "http://localhost:9000")];

interface Stand {
    readonly root: string;
    readonly deps: ConnectedPictureDeps;
    readonly spent: Spent[];
    readonly sealed: SealedRequest[];
    readonly shown: AsIsRequest[];
}

const stand = (mayGo = true): Stand => {
    const root = mkdtempSync(join(tmpdir(), "connected-picture-"));
    const spent: Spent[] = [];
    const sealed: SealedRequest[] = [];
    const shown: AsIsRequest[] = [];
    const deps = unstubbed<ConnectedPictureDeps>("deps", {
        capabilities: unstubbed<ConnectedPictureDeps["capabilities"]>("capabilities", { get: async (id) => CARDS.find((held) => held.id === id) }),
        logger: unstubbed<ConnectedPictureDeps["logger"]>("logger", { warn: () => undefined }),
        privacyShield: unstubbed<ConnectedPictureDeps["privacyShield"]>("shield", {
            seal: async (request) => {
                sealed.push(request);
                return { prompt: request.prompt.replaceAll("Anna", "[PERSON_1]"), restore: (text) => text };
            },
            mayGoAsIs: async (request) => {
                shown.push(request);
                return mayGo;
            },
        }),
        usage: unstubbed<ConnectedPictureDeps["usage"]>("usage", {
            record: async (turn) => {
                spent.push(turn);
            },
        }),
        workspace: unstubbed<ConnectedPictureDeps["workspace"]>("workspace", { root }),
    });
    return { root, deps, spent, sealed, shown };
};

interface Sent {
    readonly url: string;
    readonly headers: Headers;
    readonly body: unknown;
}

const server = (answer: (url: string) => Response, sent: Sent[] = []): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
        const body = init?.body;
        sent.push({ url: String(url), headers: new Headers(init?.headers), body: typeof body === "string" ? JSON.parse(body) : body });
        return answer(String(url));
    }) as typeof fetch;

const picture = (bytes: Buffer, more: object = {}): Response => Response.json({ created: 1, data: [{ b64_json: bytes.toString("base64") }], ...more });
const ask = (over: Partial<PictureAsk> = {}): PictureAsk => ({ prompt: " Anna on a red horse ", references: [], conversationId: "conv-1", ...over });
const ON_OPENROUTER = { provider: "endpoint/openrouter", model: MODEL };
const ON_STUDIO = { provider: "endpoint/studio", model: "flux-schnell" };

test("OpenRouter: its own path, the words as the shield lets them go, the picture filed in its own format and what it cost", async () => {
    const { root, deps, spent, sealed } = stand();
    const sent: Sent[] = [];
    const drawn = await drawOnConnection(deps, ON_OPENROUTER, ask(), stop, server(() => picture(JPEG, { usage: { cost: 0.04 } }), sent));
    expect(sent.map(({ url, body }) => ({ url, body }))).toEqual([
        { url: "https://openrouter.ai/api/v1/images", body: { model: MODEL, prompt: "[PERSON_1] on a red horse" } },
    ]);
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer key-1");
    expect(sealed).toEqual([{ provider: "endpoint/openrouter", harness: "native", conversationId: "conv-1", prompt: "Anna on a red horse", direct: true }]);
    expect(drawn.pictures).toHaveLength(1);
    expect(drawn.pictures[0]).toMatch(new RegExp(`^${IMAGEGEN}/flux-2-pro-[0-9a-f]{8}\\.jpg$`, "u"));
    expect((await readFile(join(root, drawn.pictures[0] ?? ""))).equals(JPEG)).toBe(true);
    expect(spent).toEqual([
        expect.objectContaining({ provider: "endpoint/openrouter", model: MODEL, job: "image", purpose: "request", conversationId: "conv-1", turns: 0, costUsd: 0.04, costKnown: true }),
    ]);
});

test("OpenRouter takes references in the same request, each as the picture it is", async () => {
    const { root, deps, shown } = stand();
    const hero = join(root, "hero.png");
    await writeFile(hero, PNG);
    const sent: Sent[] = [];
    await drawOnConnection(deps, ON_OPENROUTER, ask({ references: [hero] }), stop, server(() => picture(PNG), sent));
    expect(sent[0]?.body).toMatchObject({ input_references: [{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG.toString("base64")}` } }] });
    expect(shown).toEqual([expect.objectContaining({ provider: "endpoint/openrouter", protocol: "image", what: { picture: PNG } })]);
});

test("any other server: OpenAI's own two paths, a form where there are references", async () => {
    const { root, deps, spent } = stand();
    const hero = join(root, "hero.png");
    await writeFile(hero, PNG);
    const sent: Sent[] = [];
    const fetchImpl = server(() => picture(PNG), sent);
    await drawOnConnection(deps, ON_STUDIO, ask(), stop, fetchImpl);
    await drawOnConnection(deps, ON_STUDIO, ask({ references: [hero] }), stop, fetchImpl);
    await drawOnConnection(deps, ON_STUDIO, ask({ references: [hero, hero] }), stop, fetchImpl);
    expect(sent.map(({ url }) => url)).toEqual([
        "http://localhost:9000/v1/images/generations",
        "http://localhost:9000/v1/images/edits",
        "http://localhost:9000/v1/images/edits",
    ]);
    const forms = sent.flatMap(({ body }) => (body instanceof FormData ? [[...body.keys()]] : []));
    expect(forms).toEqual([
        ["model", "prompt", "image"],
        ["model", "prompt", "image[]", "image[]"],
    ]);
    // A server that names no price is written down as one whose price is not known.
    expect(spent[0]).toMatchObject({ costUsd: 0, costKnown: false });
});

test("a picture answered as a link is fetched without the key, from an encrypted address or the server's own", async () => {
    const { root, deps } = stand();
    const sent: Sent[] = [];
    const linked = (link: string) => server((url) => (url === link ? new Response(PNG) : Response.json({ data: [{ url: link }] })), sent);
    const drawn = await drawOnConnection(deps, ON_STUDIO, ask(), stop, linked("https://files.example/one.png"));
    expect((await readFile(join(root, drawn.pictures[0] ?? ""))).equals(PNG)).toBe(true);
    expect(sent[1]?.headers.has("authorization")).toBe(false);
    await drawOnConnection(deps, ON_STUDIO, ask(), stop, linked("http://localhost:9000/files/one.png"));
    await expect(drawOnConnection(deps, ON_STUDIO, ask(), stop, linked("http://169.254.169.254/one.png"))).rejects.toThrow("does not follow");
});

test("a reference the shield keeps stops the picture: nothing is sent and nothing is spent", async () => {
    const { root, deps, spent } = stand(false);
    const hero = join(root, "passport.png");
    await writeFile(hero, PNG);
    const sent: Sent[] = [];
    await expect(drawOnConnection(deps, ON_OPENROUTER, ask({ references: [hero] }), stop, server(() => picture(PNG), sent))).rejects.toThrow("the privacy shield kept the reference passport.png from OpenRouter");
    expect([sent, spent]).toEqual([[], []]);
});

test("why there is no picture, in the server's own words where it has any", async () => {
    const { deps, spent } = stand();
    const drawing = (answer: () => Response) => drawOnConnection(deps, ON_OPENROUTER, ask(), stop, server(answer));
    await expect(drawing(() => Response.json({ error: { message: "Insufficient credits" } }, { status: 402 }))).rejects.toThrow("Insufficient credits");
    await expect(drawing(() => new Response("<html>", { status: 200 }))).rejects.toThrow("OpenRouter answered without a picture");
    expect(spent).toEqual([]);
    await expect(drawing(() => picture(Buffer.from("<!doctype html>")))).rejects.toThrow("OpenRouter answered with something that is no picture");
    await expect(drawOnConnection(deps, { provider: "endpoint/gone", model: "x" }, ask(), stop, server(() => picture(PNG)))).rejects.toThrow("no longer here");
});

test("a stopped picture ends as stopped", async () => {
    const { deps } = stand();
    const ended = new AbortController();
    const fetchImpl = (async () => {
        ended.abort(new Error("stopped"));
        throw new Error("socket closed");
    }) as unknown as typeof fetch;
    await expect(drawOnConnection(deps, ON_OPENROUTER, ask(), ended.signal, fetchImpl)).rejects.toThrow("stopped");
});
