import type { DiagnosticsAnswer, DiagnosticsQuery } from "@intentic/sandbox-contract/schemas/diagnostics";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import { OWNER_REACH } from "../auth/actor.js";
import { type ConversationReader, conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import type { Services } from "../composition.js";
import { createFleetReads } from "../conversations/recall/fleet-reads.js";
import { runDiagnosticsQuery } from "../logs/diagnostics-queries.js";

// THIS SANDBOX'S RECORDS, as a contact's `records.*` calls read them (links/contacts/contact-calls.ts): another sandbox
// reading this one's conversations, logs and diagnostics without starting a turn, for looking into a problem from there.
// Every answer is one this sandbox already gives its own agents (`agents ls|find|show|bundle`, `diagnostics`), and none
// can change anything.

// One fleet read asked of the records: the roster or a search (no handle), one conversation, or its bundle, with the rest of
// its query as `agents ls|find|show` send it.
export interface FleetAsk {
    readonly handle?: string | undefined;
    readonly bundle?: boolean;
    readonly query?: Readonly<Record<string, string>> | undefined;
}

// A read's answer as its door gave it: the status and the JSON body, a refusal (no such conversation, an ambiguous handle
// with its candidates) included.
export interface RecordsAnswer {
    readonly status: number;
    readonly body: unknown;
}

/**
 * One fleet read made with `reader`'s eyes, by the very handlers `agents ls|find|show|bundle` are served by
 * (conversations/recall/fleet-reads.ts), asked by path the way a request names them, so a contact's records call, which is
 * no request of its own, is answered exactly as theirs are.
 */
export const fleetReadAs = async (services: Services, reader: ConversationReader, ask: FleetAsk): Promise<RecordsAnswer> => {
    const reads = createFleetReads(services, async () => reader);
    const app = new Hono<AppEnv>().get("/fleet", reads.list).get("/fleet/:handle", reads.show).get("/fleet/:handle/bundle", reads.bundle);
    const path = ask.handle === undefined ? "/fleet" : `/fleet/${encodeURIComponent(ask.handle)}${ask.bundle === true ? "/bundle" : ""}`;
    const query = new URLSearchParams({ ...ask.query }).toString();
    const response = await app.request(`http://records.internal${path}${query === "" ? "" : `?${query}`}`);
    return { status: response.status, body: await response.json() };
};

/** One diagnostics query of this sandbox's records: the text and this sandbox's name. */
export const recordsDiagnostics = async (services: Pick<Services, "config" | "usage" | "info">, query: DiagnosticsQuery): Promise<DiagnosticsAnswer> => ({
    text: await runDiagnosticsQuery({ historyRoot: services.config.historyRoot, usage: services.usage }, query),
    sandbox: services.info?.name ?? "this sandbox",
});

/** Whose eyes a sandbox-wide records read is made with: this sandbox's own tools', every conversation but a private one. */
export const sandboxReader = (services: Pick<Services, "agents">): ConversationReader => conversationReader(OWNER_REACH, registryProvenance(services.agents));
