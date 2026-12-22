import {
    InboundLinkMintSchema,
    InboundLinkTermsUpdateSchema,
    LINK_MAX_HOPS,
    type LinkHello,
    LinkRequestDecisionSchema,
} from "@intentic/sandbox-contract/schemas/links";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { ownerDenied } from "../auth/owner-gates.js";
import { opt } from "../opt.js";
import type { InboundLinks, ResolvedLink } from "./inbound-links.js";
import { decideTask, type LinkServices, type LinkTaskDeps, linkTaskDepsOf } from "./link-tasks.js";
import { normalizeAddress } from "@intentic/sandbox-contract/s2s";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { taskDoorsOf } from "./task-doors.js";
import { linkBody as bodyOf, presentedLink } from "./link-door.js";

// compat(daemon<1.437.0): the whole file; a sandbox with contacts hands its tasks over as messages (contacts/taking.ts).
// The two halves of a link as routes. The owner's (`/system/links`): mint one, change its terms, revoke it, answer a task
// that waits on them; each refused to anyone below the operating tier, like a control token's. The link doors (`/link`):
// called by the asking sandbox's daemon with the link token, each answering for the conversations that link opened and
// nothing else, which is the whole of what a link reaches here.

export interface LinkRoutesDeps extends LinkTaskDeps {
    // The links themselves, not only their task book: the owner's routes mint, re-term and revoke them.
    readonly links: InboundLinks;
    readonly auth: Services["auth"];
    // What this sandbox calls itself, told to the asking side so its agent can name where the work went.
    readonly sandboxName: () => string;
    // The roles a link's tasks may wear, by id, with the name each is shown by.
    readonly roles: () => Promise<readonly { readonly id: string; readonly label?: string | undefined }[]>;
    // The services a link's tasks may act as, by id (docs/architecture/access.md).
    readonly serviceIds?: () => Promise<readonly string[]>;
    // Whether the sandbox at an address takes contacts, by the identity it serves there; absent, none is asked.
    readonly takesContacts?: (url: string) => Promise<boolean>;
}

/** The routes' deps, read off the daemon's services. */
const linkRoutesDepsOf = (services: LinkServices & Pick<Services, "inboundLinks" | "auth" | "info" | "roles" | "s2s">): LinkRoutesDeps => ({
    ...linkTaskDepsOf(services, services.inboundLinks),
    links: services.inboundLinks,
    auth: services.auth,
    sandboxName: () => services.info?.name ?? "this sandbox",
    roles: async () => (await services.roles.list()).map((role) => ({ id: role.id, label: role.label })),
    serviceIds: async () => (await services.services?.list())?.map((service) => service.id) ?? [],
    takesContacts: async (url) => {
        const host = normalizeAddress(url);
        return host !== undefined && (await services.s2s.core.deps.resolve(host)).ok;
    },
});

// A role the terms name must exist: an unknown one would deny every task everything (roles.ts turnRole), which
// reads to the asking side as a link that silently does nothing.
const unknownRole = async (deps: LinkRoutesDeps, actsAs: string | undefined): Promise<string | undefined> => {
    if (actsAs === undefined) {
        return undefined;
    }
    const cast = await deps.roles();
    return cast.some((role) => role.id === actsAs) ? undefined : `no role here is called "${actsAs}"`;
};

// A service the terms name must exist: tasks acting as one that does not would each be refused (link-tasks.ts).
const unknownService = async (deps: LinkRoutesDeps, runAs: string | null | undefined): Promise<string | undefined> => {
    if (runAs === undefined || runAs === null) {
        return undefined;
    }
    const known = (await deps.serviceIds?.()) ?? [];
    return known.includes(runAs) ? undefined : `no service here is called "${runAs}"`;
};

// What GET /link answers: the link still works, and the terms it is held to, the role by the name it is shown by.
const helloOf = async (deps: LinkRoutesDeps, link: ResolvedLink): Promise<LinkHello> => {
    const role = link.terms.actsAs === undefined ? undefined : (await deps.roles()).find((candidate) => candidate.id === link.terms.actsAs);
    return {
        sandbox: deps.sandboxName(),
        link: { id: link.id, label: link.label },
        terms: {
            approve: link.terms.approve,
            turnsPerHour: link.terms.turnsPerHour,
            ...opt("role", role === undefined ? undefined : (role.label ?? role.id)),
            tasks: link.terms.tasks,
            records: link.terms.records,
            operate: link.terms.operate,
        },
        maxHops: LINK_MAX_HOPS,
    };
};

export const createLinkRoutes = (deps: LinkRoutesDeps) => {
    const owner = async (c: Context<AppEnv>): Promise<Response | undefined> => ownerDenied({ auth: deps.auth }, c);

    return {
        /* The owner's half. */

        /** GET /system/links */
        list: async (c: Context<AppEnv>): Promise<Response> => (await owner(c)) ?? c.json({ links: await deps.links.list() }),
        /** POST /system/links */
        mint: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await owner(c);
            if (denied !== undefined) {
                return denied;
            }
            const body = await bodyOf(c, InboundLinkMintSchema);
            if (!body.ok) {
                return body.response;
            }
            const missing = (await unknownRole(deps, body.value.terms?.actsAs)) ?? (await unknownService(deps, body.value.terms?.runAs));
            if (missing !== undefined) {
                return c.json({ error: missing }, 400);
            }
            // Nothing new starts on a link between two sandboxes that could be contacts (2026-12-21): an editor pairs them as
            // such before it ever mints one, so only an older page, or a hand-made request, gets here.
            const { from } = body.value;
            if (from?.url !== undefined && (await deps.takesContacts?.(from.url)) === true) {
                return c.json({ error: `${body.value.label} takes contacts, which replaced links: pair the two as contacts, from Messages` }, 409);
            }
            // The minter is who the middleware verified for this request, never a field of the body.
            const createdBy = c.get("identity")?.email;
            const minted = await deps.links.mint(body.value.label, { from, terms: body.value.terms, createdBy });
            deps.logger.info({ link: minted.id, label: body.value.label, by: createdBy }, "link: minted");
            return c.json(minted);
        },
        /** POST /system/links/{id} */
        update: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await owner(c);
            if (denied !== undefined) {
                return denied;
            }
            const body = await bodyOf(c, InboundLinkTermsUpdateSchema);
            if (!body.ok) {
                return body.response;
            }
            const missing = (await unknownRole(deps, body.value.actsAs ?? undefined)) ?? (await unknownService(deps, body.value.runAs));
            if (missing !== undefined) {
                return c.json({ error: missing }, 400);
            }
            const summary = await deps.links.update(c.req.param("id") ?? "", body.value);
            return summary === undefined ? c.json({ error: "no such link" }, 404) : c.json(summary);
        },
        /** DELETE /system/links/{id} */
        revoke: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await owner(c);
            if (denied !== undefined) {
                return denied;
            }
            const id = c.req.param("id") ?? "";
            if (!(await deps.links.revoke(id))) {
                return c.json({ error: "no such link" }, 404);
            }
            // Conversations it opened stay: they are this sandbox's now, and only the asking side loses its way to them.
            deps.logger.info({ link: id }, "link: revoked");
            return c.json({ ok: true });
        },
        /** POST /system/links/{id}/requests/{request} */
        decide: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await owner(c);
            if (denied !== undefined) {
                return denied;
            }
            const body = await bodyOf(c, LinkRequestDecisionSchema);
            if (!body.ok) {
                return body.response;
            }
            const summary = await deps.links.summary(c.req.param("id") ?? "");
            if (summary === undefined) {
                return c.json({ error: "no such link" }, 404);
            }
            const decided = await decideTask(deps, { id: summary.id, label: summary.label, terms: summary.terms }, c.req.param("request") ?? "", body.value.approve);
            if ("refused" in decided) {
                return c.json({ error: decided.message }, decided.refused);
            }
            return c.json((await deps.links.summary(summary.id)) ?? summary);
        },

        /* The link doors, its tasks' beside it (task-doors.ts). */

        /** GET /link */
        hello: async (c: Context<AppEnv>): Promise<Response> => {
            const link = await presentedLink(deps, c);
            if (link instanceof Response) {
                return link;
            }
            return c.json(await helloOf(deps, link));
        },
        ...taskDoorsOf(deps, (c) => presentedLink(deps, c), "This link opened no conversation by that id."),
    };
};

// Linked sandboxes: the owner's links for other sandboxes of theirs (mint, terms, revoke, a waiting task's answer), and
// the doors those sandboxes hand tasks through, each reaching only the conversations its own link opened.
export const linkRawRoutes = defineRawRoutes((services: Services) => {
    const deps = linkRoutesDepsOf(services);
    const links = createLinkRoutes(deps);
    return {
        "GET /system/links": links.list,
        "POST /system/links": links.mint,
        "POST /system/links/{id}": links.update,
        "DELETE /system/links/{id}": links.revoke,
        "POST /system/links/{id}/requests/{request}": links.decide,
        "GET /link": links.hello,
        "POST /link/conversations": links.ask,
        "GET /link/conversations/{id}": links.status,
        "POST /link/conversations/{id}/messages": links.message,
        "POST /link/conversations/{id}/answer": links.answer,
        "POST /link/conversations/{id}/stop": links.stop,
    };
});
