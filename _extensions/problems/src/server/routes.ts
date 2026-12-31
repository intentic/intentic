import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller } from "@intentic/extension-api";
import { FindingActionSchema, type FixResponse, FixRequestSchema, type Snapshot, WireRequestSchema } from "../wire.js";
import { PressRefused, SourceRefused } from "./reader.js";
import type { Held, Service } from "./service.js";

/* THE VIEW'S DOORS, under /x/<id>: the snapshot is a read anyone who reaches the view may make; a press that changes
   something for everybody (marking fixed in PostHog, putting a problem away, pointing alerts here, the yes to a step in
   production) is held to a maintainer; putting an agent on one starts the turn as whoever pressed, and the daemon holds
   that to their own access (POST /agent's collaborator floor). */

// Everything a door answers.
type Answer = Snapshot | FixResponse | { readonly error: string; readonly conversationId?: string } | { readonly ok: true } | { readonly created: number };
const json = (body: Answer, status = 200): Response => Response.json(body, { status });

// A person at the maintainer floor or above, or nobody on a sandbox that runs without sign-in.
const maintains = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const FORBIDDEN = `changing a problem for everybody is for a maintainer of this sandbox`;
const GONE = `that problem is no longer open; read the board again`;

// A refusal in the reader's terms: the press's own, the source's, or the sandbox's. Neither the source's nor the daemon's
// is a 5xx (424 instead): between here and the browser a 500 or 502-599 reads as the sandbox itself being down (the
// editor's outage rule, the edge, a tunnel's error page), and a "Mark as fixed" PostHog refused reached the reader as a
// bare "Failed to fetch" instead of PostHog's words (2026-11-29).
const refused = (error: Error): Response => {
    if (error instanceof PressRefused) {
        return json({ error: error.message }, 409);
    }
    if (error instanceof SourceRefused) {
        return json({ error: [error.message, error.hint].filter((part) => part !== undefined).join(` `) }, 424);
    }
    return json({ error: error.message }, 500);
};

const bodyOf = async (request: Request): Promise<Parameters<typeof FixRequestSchema.safeParse>[0]> => request.json().catch(() => ({}));

const fix = async (held: Held, request: Request, caller: ExtensionCaller | undefined): Promise<Response> => {
    const input = FixRequestSchema.safeParse(await bodyOf(request));
    if (!input.success) {
        return json({ error: `a fix names an optional pick, mode, booking and step` }, 400);
    }
    if (input.data.step !== undefined && !maintains(caller)) {
        return json({ error: `having an agent take the owner's step is for a maintainer of this sandbox` }, 403);
    }
    const attempt = await held.fix(input.data, caller);
    if (attempt.kind === `refused`) {
        return json({ error: attempt.reason }, 424);
    }
    return attempt.kind === `busy` ? json({ error: attempt.reason, conversationId: attempt.conversationId }, 409) : json({ conversationId: attempt.conversationId });
};

export const routesOf = (service: Service, callerOf: (request: Request) => ExtensionCaller | undefined) => {
    // One press on a finding the reader may make and the finding takes.
    const press = async (request: Request, id: string, verb: string): Promise<Response> => {
        const action = FindingActionSchema.exclude([`wire`]).safeParse(verb);
        if (!action.success) {
            return json({ error: `no such press` }, 404);
        }
        const caller = callerOf(request);
        if (action.data !== `fix` && !maintains(caller)) {
            return json({ error: FORBIDDEN }, 403);
        }
        const held = await service.held(id);
        if (held === undefined) {
            return json({ error: GONE }, 404);
        }
        if (!held.finding.actions.includes(action.data)) {
            return json({ error: `this problem takes no "${action.data}"` }, 409);
        }
        if (action.data === `fix`) {
            return fix(held, request, caller);
        }
        await held.press(action.data);
        return json({ ok: true });
    };

    const wire = async (request: Request, connection: string): Promise<Response> => {
        if (!maintains(callerOf(request))) {
            return json({ error: FORBIDDEN }, 403);
        }
        const input = WireRequestSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: `pointing PostHog here needs this sandbox's public address` }, 400);
        }
        return json({ created: await service.wire(connection, input.data.origin) });
    };

    return async (request: Request): Promise<Response | undefined> => {
        const [, head, id, verb, extra] = new URL(request.url).pathname.split(`/`).map((segment) => decodeURIComponent(segment));
        const line = `${request.method} ${head ?? ``}`;
        try {
            if (line === `GET snapshot` && id === undefined) {
                return json(await service.snapshot());
            }
            if (line === `POST refresh` && id === undefined) {
                await service.refresh();
                return json(await service.snapshot());
            }
            if (id === undefined || verb === undefined || extra !== undefined) {
                return undefined;
            }
            if (line === `POST findings`) {
                return await press(request, id, verb);
            }
            if (line === `POST connections` && verb === `wire`) {
                return await wire(request, id);
            }
        } catch (error) {
            return refused(error instanceof Error ? error : new Error(errorMessage(error)));
        }
        return undefined;
    };
};
