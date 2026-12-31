import { randomUUID } from "node:crypto";
import type { ExtensionServerApi, ServerActivation } from "@intentic/extension-api";
import { LISTENER_DISPATCH_KEY_HEADER, ListenerHeardSchema, type ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { daemonChats, WEBCHAT_PROVIDER } from "./chats.js";
import { doorRoutes } from "./door.js";
import { filesStore } from "./files/files.js";
import { daemonVerifier } from "./identity.js";
import { fileInstallsStore } from "./installs.js";
import { OUTBOX_FILE, workspaceOutbox } from "./outbox.js";
import { WRITING_MS } from "../limits.js";
import { writing } from "./pace.js";
import { formerThreads } from "./threads.js";
import { verifyTurnstile } from "./turnstile.js";
import { createAnswering } from "./visitors/answering.js";
import { visitorsStore } from "./visitors/store.js";
import { visitorsRoutes } from "./visitors/visitors.routes.js";

// THE BACKEND (2026-11-26): the Visitor chat, which the daemon ran itself until then (its webchat/ module). It runs only
// while this extension is on, and the daemon keeps nothing of the feature but the doors every extension gets:
// - the public door (`contributes.publicRoutes`): the widget's script, a chat's settings, a visitor's message with the
//   answer streamed back, its files, and the poll for later answers, behind the daemon's protections (door.ts);
// - the listener door, which wakes a chat's automation through this extension's `webchat` source, held to the owner's
//   floor for a website visitor (wake.ts), and the identity door beside it, which says who a signed-in visitor is;
// - /x/intentic.visitor-chat for the install panel (which sites loaded a chat's widget) and for the Contacts page, where a
//   person reads a visitor's chat and answers it (visitors/, 2026-12-31).
// The gateway process (src/gateway) writes the answers a visitor's stream did not carry into the outbox, which this files in
// their conversation.

// The install panel's one read: `installs/<chat id>`.
const INSTALLS_ROUTE = `installs`;

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const now = Date.now;
    const installs = fileInstallsStore(api);
    const outbox = workspaceOutbox(api);
    const files = filesStore(api, now);
    const store = visitorsStore(api, files, now);
    const atIt = writing(WRITING_MS);
    const chats = daemonChats(() => api.daemon.rpc.automations.list(), now);
    // Named by the message's own id, so a retry of the same request is admitted once.
    const toListener = (query: string, message: ListenerMessage): Promise<Response> =>
        api.daemon.request(`/listeners/${WEBCHAT_PROVIDER}/dispatch?${query}`, {
            method: `POST`,
            headers: { "content-type": `application/json`, [LISTENER_DISPATCH_KEY_HEADER]: message.id || randomUUID() },
            body: JSON.stringify(message),
        });
    const answering = createAnswering({
        store,
        files,
        outbox,
        dispatch: (message) => toListener(`stream=1`, message),
        stop: async (conversationId, { conversation, name }) => {
            const answer = await api.daemon.request(`/listeners/${WEBCHAT_PROVIDER}/stop`, {
                method: `POST`,
                headers: { "content-type": `application/json` },
                body: JSON.stringify({ conversationId, author: { id: conversation, name: name ?? `visitor` } }),
            });
            if (!answer.ok) {
                throw new Error(`${answer.status}: ${(await answer.text()).slice(0, 200)}`);
            }
        },
        at: (moment, label, run) => api.work.at(moment, label, run),
        log: api.log,
        now,
    });

    api.publicRoutes.serve(
        doorRoutes({
            chats,
            visitors: store,
            former: formerThreads(api, outbox),
            answering,
            files,
            writing: atIt,
            outbox,
            installs,
            verifyIdToken: daemonVerifier((path, init) => api.daemon.request(path, init), api.log),
            verifyTurnstile,
            heard: async (message, ring) => {
                const answer = await toListener(ring ? `answer=person&notify=1` : `answer=person`, message);
                // A sandbox that could not say has not turned them away: the message is kept, and somebody reads it.
                return answer.ok ? ListenerHeardSchema.parse(await answer.json()).heard : true;
            },
            log: api.log,
            now,
            extensionDir: api.extensionDir,
        }),
    );

    const visitors = visitorsRoutes({ store, answering, files, writing: atIt, now, chats, callerOf: (request) => api.caller(request) });
    api.routes.mount(async (request) => {
        const [, head, id, more] = new URL(request.url).pathname.split(`/`);
        if (request.method !== `GET` || head !== INSTALLS_ROUTE || id === undefined || id === `` || more !== undefined) {
            return visitors(request);
        }
        return Response.json({ origins: await installs.list(decodeURIComponent(id)) });
    });

    // A reply the gateway took for a visitor (an approved answer, a person writing as the agent) is filed as it comes, so the
    // Contacts page has it before the visitor's page asks. An empty batch is a write nobody could name.
    const taking = (): void => void answering.takeOwed().catch((error: Error) => api.log(`replies owed to visitors could not be read: ${error.message}`));
    const outboxChanges = api.workspace.onDidChangeFiles((paths) => {
        if (paths.length === 0 || paths.includes(OUTBOX_FILE)) {
            taking();
        }
    });
    void answering.start().catch((error: Error) => api.log(`visitors' conversations could not be read: ${error.message}`));
    void store
        .list()
        .then((threads) => files.sweep(threads.map(([id]) => id)))
        .catch((error: Error) => api.log(`files of visitors no longer kept could not be removed: ${error.message}`));

    return {
        deactivate: () => {
            outboxChanges.dispose();
            answering.dispose();
            return installs.flush();
        },
    };
};
