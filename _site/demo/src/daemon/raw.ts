import type { SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import { type RawContext, type RawRoutes, refuse } from "@intentic/contract-serve";
import { workspaceRoutes } from "./workspace/workspace.routes";
import { workspaceRaw } from "./workspace/rawFile";
import { repoAppsBackend } from "./workspace/graph";
import { maintenanceBackend } from "./extensions/maintenance.backend";
import { issuesBackend } from "./extensions/issues.backend";
import { deploymentsBackend } from "./extensions/deployments.backend";
import { pipelinesBackend } from "./board/ci.handler";
import { networkBackend } from "./extensions/network.backend";
import { productHealthBackend } from "./extensions/product-health.backend";
import { forgeInboxBackend } from "./extensions/forge-inbox.backend";
import { visitorChatBackend } from "./extensions/visitor-chat.backend";
import { linksRoutes } from "./machine/links.routes";
import { cameraRoutes } from "./camera/camera.routes";
import { s2sRoutes } from "./s2s/s2s.routes";
import { machineRoutes } from "./machine/machine.routes";
import { signInRoutes } from "./account/signIn.routes";
import { KNOWLEDGE_BASE } from "../../vendor/knowledge/wire-types";
import { healthAt } from "../world/addresses";
import { HANDOVER_DOCX, HANDOVER_DOCX_BEFORE } from "../fixture/document";
import {
    deleteKnowledgeNote,
    knowledgeGraph,
    knowledgeNoteAt,
    knowledgeNotes,
    knowledgeOverview,
    knowledgeSearch,
    saveKnowledgeNote,
} from "../fixture/knowledge";
import { vendoredBundle } from "../fixture/sandbox";
import { json } from "../transport";
import { browserRaw } from "./machine/browserTools";
import { conversationBundle } from "./board/bundle";
import { STARTED_AT } from "./board/roster";

// The routes the daemon serves outside oRPC that the app reaches here: file bytes, and the knowledge and repo-apps
// extensions' own namespaces.

// The document's bytes, as a viewer parses them: a picture of text would not do.
const documentBytes = (bytes: Uint8Array<ArrayBuffer>): Response =>
    new Response(bytes, { status: 200, headers: { "content-type": `application/vnd.openxmlformats-officedocument.wordprocessingml.document` } });

// Served under the extension's own namespace and paths, so a boundary move is a compile error, not an empty panel.
// Answers come from the extension's real engine over fixture/knowledge.ts.
const knowledge: Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>> = {
    [`GET ${KNOWLEDGE_BASE}/overview`]: () => json(knowledgeOverview()),
    [`GET ${KNOWLEDGE_BASE}/notes`]: () => json({ notes: knowledgeNotes() }),
    [`GET ${KNOWLEDGE_BASE}/search`]: ({ url }) => json({ hits: knowledgeSearch(url.searchParams) }),
    [`GET ${KNOWLEDGE_BASE}/note`]: ({ url }) => json(knowledgeNoteAt(url.searchParams.get(`path`) ?? ``) ?? refuse(`No such note.`, 404)),
    [`GET ${KNOWLEDGE_BASE}/graph`]: ({ url }) => json(knowledgeGraph(url.searchParams)),
    // Refuses exactly what the real backend refuses: a path outside the knowledge folder, or not a note.
    [`PUT ${KNOWLEDGE_BASE}/note`]: async ({ request }) => {
        const { path, content } = (await request.json()) as { path?: string; content?: string };
        return saveKnowledgeNote(Date.now(), path ?? ``, content ?? ``)
            ? json({ ok: true })
            : refuse(`That is not a markdown note inside the knowledge folder.`, 400);
    },
    [`DELETE ${KNOWLEDGE_BASE}/note`]: async ({ request }) => {
        const path = ((await request.json()) as { path?: string }).path ?? ``;
        return deleteKnowledgeNote(Date.now(), path) ? json({ ok: true }) : refuse(`No such note.`, 404);
    },
    // The demo knowledge base already started, so this only ever answers nothing to write.
    [`POST ${KNOWLEDGE_BASE}/seed`]: () => json({ written: [] }),
};

// Every extension backend the demo stands in for, by method and path.
const backends: typeof knowledge = { ...knowledge, ...repoAppsBackend, ...maintenanceBackend, ...issuesBackend, ...visitorChatBackend, ...pipelinesBackend, ...productHealthBackend, ...forgeInboxBackend, ...networkBackend, ...deploymentsBackend };

// The routes the daemon serves outside oRPC that the app reaches here, keyed as the contract declares them.
export const raw = {
    // A booted daemon at a sandbox's address; no loopback shortcut, since nothing listens on this computer's ports.
    "GET /health": ({ url }) => {
        const health = healthAt(url);
        return health === undefined ? json({ error: `The demo has no local daemon to shortcut to.` }, 404) : json(health);
    },
    // A WebSocket can't carry a bearer header, so this ticket stands in for one per upgrade.
    "POST /system/ws-ticket": () => json({ ticket: `demo-ticket` }),
    // intentic-netd's own answer in a real sandbox: a daemon that is up, idle and never restarted.
    "GET /system/vitals": () =>
        json({
            node: `up`,
            lagMs: 1,
            restarts: 0,
            uptimeS: Math.floor((Date.now() - STARTED_AT) / 1000),
            pressure: { cpu: 0.3, memory: 0, io: 0.1 },
        } satisfies SandboxVitals),
    // A conversation's recorded document: the same bytes, since the fixture keeps one tree and every result is in it.
    "GET /agents/{id}/documents/raw": ({ url }) => workspaceRaw(url.searchParams.get(`path`) ?? ``),
    // A conversation's debug bundle, as the session menu's Download debug bundle saves it (board/bundle.ts).
    "GET /fleet/{handle}/bundle": ({ param }) => json(conversationBundle(param(`handle`))),
    // Pre-flight for the upload queue; nothing here is ever a re-drop, so it always reports none to skip.
    "POST /workspace/upload-diff": () => json({ skip: [] }),
    // The visitor's own window's uploads and saved downloads (machine/browserTools.ts).
    ...browserRaw,
    // The one binary diff the demo carries whole: the handover document, both versions built in code.
    "GET /diff/raw": ({ url }) => documentBytes(url.searchParams.get(`which`) === `before` ? HANDOVER_DOCX_BEFORE : HANDOVER_DOCX),
    // The listed extensions' bundles, served as a daemon serves an installed checkout's `entry`; the loader blob-imports
    // them, so the demo runs the published bytes rather than a compiled-in copy.
    "GET /extensions/{id}/bundle": ({ param }) => vendoredBundle(param(`id`)),
    // The demo extensions answer in the same namespaces their real backends use.
    "ALL /x/*": (context) => backends[`${context.request.method} ${context.url.pathname}`]?.(context),
    // Each area's routes from a file of its own (`<area>/<name>.routes.ts`), so they can be answered without touching this table.
    ...workspaceRoutes,
    ...linksRoutes,
    ...s2sRoutes,
    ...machineRoutes,
    ...signInRoutes,
    ...cameraRoutes,
} satisfies RawRoutes;
