import { type FakeExtension, fakeExtensionApi } from "@intentic/extension-api/testing";
import { z } from "zod";
import { manifest } from "../manifest.js";
import { VisitorChatSchema } from "../wire.js";
import * as server from "./server.js";

// The backend as the host activates it, on the SDK's fake daemon (@intentic/extension-api/testing), which refuses any
// daemon route the manifest does not declare, as the daemon would: GET /automations by declaration, and the `webchat`
// listener's own routes (dispatch, identity) because the extension owns that listener. Each public route is reached as
// the daemon's door hands it over, with what the door checked.

// One dispatch the backend sent: where, and the listener message, read as JSON.
const DispatchedSchema = z.record(z.string(), z.unknown());
export interface Dispatched {
    readonly url: string;
    readonly body: z.infer<typeof DispatchedSchema>;
}

// A chat as the daemon lists it (the contract's typed client parses the answer, so it must be one).
const CHAT = { id: `chat`, prompt: `Answer the visitor.`, enabled: true, trigger: { kind: `listener`, provider: `webchat`, allowedOrigins: [`https://shop.example`] }, runs: [] };

export interface Setup {
    // Read on every ask, so a test may change the chat's settings between two of them.
    webchat?: Record<string, unknown>;
    // Whether the sandbox takes a message a person answers.
    heard?: boolean;
    // What the dispatch answer waits for before its frames, standing for an agent at work.
    working?: Promise<void>;
    readonly workspaceRoot?: string;
    // A checkout with the widget built in it.
    readonly extensionDir?: string;
    // The ndjson frames the daemon's streamed dispatch answers with.
    readonly frames?: readonly Record<string, unknown>[];
    // The same for each message in turn, where they differ.
    readonly byMessage?: readonly { readonly frames: readonly Record<string, unknown>[]; readonly working?: Promise<void> }[];
    readonly identity?: Response;
    // The dispatch answer's bytes per chunk; whole when unset.
    readonly chunkSize?: number;
}

const running = new Set<FakeExtension>();
/** What every test of the backend ends with: each one it started stopped and its folders gone. */
export const stopAll = async (): Promise<void> => {
    for (const extension of running) {
        await extension.deactivate();
        await extension.dispose();
    }
    running.clear();
};

export const start = async (setup: Setup = {}) => {
    const dispatched: Dispatched[] = [];
    const plain = setup.frames ?? [{ automationId: `chat`, delta: `Hello` }, { automationId: `chat`, delta: ` there` }, { automationId: `chat`, end: true }];
    const extension = await fakeExtensionApi({
        manifest,
        ...(setup.workspaceRoot === undefined ? {} : { workspaceRoot: setup.workspaceRoot }),
        ...(setup.extensionDir === undefined ? {} : { extensionDir: setup.extensionDir }),
        daemon: async (request) => {
            const url = new URL(request.url);
            // allow(contract-paths): this fake plays the daemon and serves its automations, no client calls it here
            if (request.method === `GET` && url.pathname === `/automations`) {
                return Response.json({ automations: [{ ...CHAT, webchat: setup.webchat }] });
            }
            if (request.method === `POST` && url.pathname === `/listeners/webchat/dispatch`) {
                dispatched.push({ url: `${url.pathname}${url.search}`, body: DispatchedSchema.parse(await request.json()) });
                if (url.searchParams.get(`answer`) === `person`) {
                    return Response.json({ heard: setup.heard ?? true });
                }
                const { frames, working } = setup.byMessage?.[dispatched.length - 1] ?? { frames: plain, working: setup.working };
                const bytes = new TextEncoder().encode(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(``));
                const size = setup.chunkSize ?? bytes.length;
                let at = 0;
                const body = new ReadableStream<Uint8Array>({
                    async pull(controller) {
                        await working;
                        if (at >= bytes.length) {
                            controller.close();
                            return;
                        }
                        controller.enqueue(bytes.slice(at, (at += size)));
                    },
                });
                return new Response(body, { headers: { "content-type": `application/x-ndjson` } });
            }
            if (request.method === `POST` && url.pathname === `/listeners/webchat/stop`) {
                dispatched.push({ url: url.pathname, body: DispatchedSchema.parse(await request.json()) });
                return Response.json({ stopped: true });
            }
            if (request.method === `POST` && url.pathname === `/listeners/webchat/identity`) {
                return setup.identity ?? Response.json({ error: `unauthorized` }, { status: 401 });
            }
            return undefined;
        },
    });
    running.add(extension);
    await extension.activate(server);
    return { extension, dispatched };
};

export const SHOP = `https://shop.example`;
export const send = (ext: FakeExtension, body: Record<string, unknown>, route = `message`, verified = {}) =>
    ext.publicRoute(`chat/${route}`, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) }, { origin: SHOP, ...verified });

// The browser every test writes from, and the id its first conversation is known by.
export const KEY = `browser-secret-0001`;
export const ID = `webchat:chat:c1`;

/** A press on that conversation, or a read of it, as the Contacts page makes them. */
export const page = async (ext: FakeExtension, path = `/${encodeURIComponent(ID)}`, init: RequestInit = {}) => VisitorChatSchema.parse(await (await ext.route(`visitors${path}`, init)).json());
export const press = (ext: FakeExtension, verb: string, body: object = {}) => page(ext, `/${encodeURIComponent(ID)}/${verb}`, { method: `POST`, body: JSON.stringify(body) });
