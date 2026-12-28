import type { DiagnosticsQuery } from "@intentic/sandbox-contract/schemas/diagnostics";
import type { Context } from "hono";
import { actorOfRequest, type AppEnv, buildOrpcContext, personOfRequest } from "../app-env.js";
import { isOwnersTool } from "../auth/actor.js";
import type { Services } from "../composition.js";
import { liveTurnConversations, soleLiveConversation } from "../conversations/actor/conversation-holdings.js";
import { provesOwner } from "../seams/workload-stamp.js";
import { opt } from "../opt.js";
import { askerOf, mayUse, type S2sAsker, turnAskerOf } from "../s2s/askers.js";
import { contactServerName } from "../s2s/contacts/contact-mounts.js";
import { type ContactRow, namesOf } from "../s2s/contacts/contacts-store.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { z } from "zod";
import { reachAs } from "../account-routing/person-contact.js";
import { routeCallerOf } from "./route-caller.js";

// THE ASKING SIDE OF ANOTHER SANDBOX'S RECORDS: this sandbox's agent reading a contact's conversations, logs and
// diagnostics with `--on <name>` (`agents ls|find|show|bundle`, `diagnostics`), as a `records.*` call over the contact's
// session. What may be read is decided over there, by the contact's `records` grant and a person's floor
// (link-records.ts); what is decided here is which contact this caller may use.

export type LinkReachDeps = Pick<Services, "conversations" | "s2s" | "members" | "agents" | "ownerEmail" | "config" | "workspace" | "logger" | "needs">;

// The turn a shell call is for: the one it names with its proof, else the one turn in flight.
const askingTurn = (deps: LinkReachDeps, c: Context<AppEnv>): string | undefined => {
    const named = c.req.header("x-intentic-conversation");
    if (named !== undefined && named !== "" && provesOwner(named, c.req.header("x-intentic-turn-proof"))) {
        return named;
    }
    return soleLiveConversation(deps.conversations);
};

// What the agent's commands read: the far side's body, or a refusal in `message`.
type RelayedBody = Readonly<Record<string, unknown>>;

// A JSON answer at any status the far side gave, which Hono's typed `c.json` will not take as a plain number.
const json = (body: RelayedBody, status: number): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const unreachable = (sandbox: string, message: string) => ({ ok: false, message: `"${sandbox}" did not answer: ${message}.` });

// Who asks, by the contacts' rule for who may use which (s2s/askers.ts): a sandbox-scoped contact for a maintainer or a turn
// acting for one, a person-scoped one for that person and their turns.
const askerFor = async (deps: LinkReachDeps, c: Context<AppEnv>): Promise<S2sAsker> => {
    const askers = askerDepsOf(deps);
    if (personOfRequest(c) !== undefined) {
        return askerOf(askers, buildOrpcContext(c));
    }
    const turn = askingTurn(deps, c);
    if (turn !== undefined) {
        return turnAskerOf(askers, turn);
    }
    // A shell naming no turn while none runs is the owner's own; a key that acts as a bot never is.
    const owner = isOwnersTool(actorOfRequest(c).reach) ? await deps.ownerEmail() : undefined;
    return owner !== undefined && liveTurnConversations(deps.conversations).length === 0 ? { kind: "person", email: owner.toLowerCase(), maintainer: true } : { kind: "nobody" };
};

// The contacts `name` names: exactly by id, key or address, one it had before it moved included; by a bare name (its name, its server's) only while one sandbox (one
// key) answers to it, so a contact never names itself into another contact's place (2026-11-28): such a name reads nothing.
const contactsNamed = async (deps: LinkReachDeps, name: string): Promise<readonly ContactRow[]> => {
    const wanted = name.trim().toLowerCase();
    const rows = await deps.s2s.contacts.list();
    const accepted = rows.filter((row) => row.state === "accepted");
    const exact = accepted.filter((row) => row.id === name.trim() || row.address === wanted || namesOf(row, rows).includes(wanted));
    if (exact.length > 0) {
        return exact;
    }
    const named = accepted.filter((row) => (row.name ?? row.document.name).toLowerCase() === wanted || contactServerName(row) === wanted);
    return new Set(named.map((row) => row.document.fingerprint)).size === 1 ? named : [];
};

const contactNamed = async (deps: LinkReachDeps, c: Context<AppEnv>, name: string): Promise<ContactRow | undefined> => {
    const named = await contactsNamed(deps, name);
    // Who asks is read only when a contact goes by that name: with none, the read is its person's contact's.
    const asker = named.length === 0 ? undefined : await askerFor(deps, c);
    const usable = asker === undefined ? [] : named.filter((row) => mayUse(asker, row.scope));
    return usable.find((row) => row.scope.kind === "sandbox") ?? usable[0];
};

// A far fleet answer or refusal, kept whole: only the words a refusal carries are read here.
const FarBodySchema = z.looseObject({ error: z.string().optional(), message: z.string().optional() });

// A call's refusal as the agent's commands read it: the far side's own body where it sent one (an unknown handle, an
// ambiguous one with its candidates), else its words; no answer at all is a 502.
const calledBody = (row: ContactRow, failed: { readonly status: number; readonly message: string; readonly body?: unknown }): Response => {
    const sandbox = row.name ?? row.document.name;
    if (failed.status === 0) {
        return json(unreachable(sandbox, failed.message), 502);
    }
    const far = FarBodySchema.safeParse(failed.body).data;
    return far?.message === undefined ? json({ ok: false, message: `"${sandbox}": ${failed.message}` }, failed.status) : json(far, failed.status);
};

// A fleet read's path after `/fleet` as the call that asks it: the roster or a search, one conversation, or its bundle.
const fleetCall = async (deps: LinkReachDeps, c: Context<AppEnv>, row: ContactRow): Promise<Response> => {
    const url = new URL(c.req.url);
    url.searchParams.delete("on");
    const { q, ...query } = Object.fromEntries(url.searchParams);
    const [handle, rest] = url.pathname
        .replace(/^\/fleet/u, "")
        .split("/")
        .filter((segment) => segment !== "")
        .map((segment) => decodeURIComponent(segment));
    const { client } = deps.s2s.calls;
    const answer =
        handle === undefined
            ? await client.call(row, "records.fleet", { ...opt("q", q), query })
            : rest === "bundle"
              ? await client.call(row, "records.bundle", { handle })
              : await client.call(row, "records.show", { handle, query });
    return answer.ok ? json(FarBodySchema.safeParse(answer.value).data ?? {}, 200) : calledBody(row, answer);
};

// NO CONTACT BY THAT NAME: a turn reads as the one person it acts for (2026-11-24),
// over that person's own contact in the sandbox they mean by the name, or their card goes up asking for one. A person signed
// in here has no use for it: their own editor reads the other sandbox as them directly.
const personContact = async (deps: LinkReachDeps, c: Context<AppEnv>, name: string): Promise<ContactRow | Response> => {
    const none = `No contact is called "${name}" here (\`contacts\` lists them).`;
    if (personOfRequest(c) !== undefined) {
        return json({ ok: false, message: none }, 404);
    }
    const caller = await routeCallerOf(deps, c.req.raw.headers);
    if (caller.refused !== undefined) {
        return json({ ok: false, message: caller.refused }, 403);
    }
    const { person, conversationId } = caller;
    if (person === undefined || conversationId === undefined) {
        return json({ ok: false, message: `${none} Nor can this shell read it as a person: only a turn acting for one person reads another sandbox they are in.` }, 404);
    }
    const reached = await reachAs(deps, { conversationId, person, sandbox: name, scope: "read" });
    if ("contact" in reached) {
        return reached.contact;
    }
    if ("asked" in reached) {
        return json({ ok: false, message: reached.asked }, 403);
    }
    // A sandbox too old to be a contact, or a platform that could not be asked, is a far side that did not answer.
    return reached.status === undefined || reached.status === 0
        ? json({ ok: false, message: reached.refused }, 502)
        : json({ ok: false, message: `${none} ${reached.refused}` }, 404);
};

// Whom a read asks: the contact a name names, or the asking person's own; else the refusal.
const readFrom = async (deps: LinkReachDeps, c: Context<AppEnv>, name: string): Promise<ContactRow | Response> =>
    (await contactNamed(deps, c, name)) ?? personContact(deps, c, name);

/** A fleet read (`GET /fleet…?on=<name>`), asked of the contact and answered as it answered. */
export const relayFleetRead = async (deps: LinkReachDeps, c: Context<AppEnv>, name: string): Promise<Response> => {
    const from = await readFrom(deps, c, name);
    return from instanceof Response ? from : fleetCall(deps, c, from);
};

/** A diagnostics query (`diagnostics … --on <name>`), asked of the contact. */
export const relayDiagnostics = async (deps: LinkReachDeps, c: Context<AppEnv>, name: string, query: DiagnosticsQuery): Promise<Response> => {
    const from = await readFrom(deps, c, name);
    if (from instanceof Response) {
        return from;
    }
    const answer = await deps.s2s.calls.client.call(from, "records.diagnostics", query);
    return answer.ok ? json({ ...answer.value, sandbox: from.name ?? from.document.name }, 200) : calledBody(from, answer);
};
