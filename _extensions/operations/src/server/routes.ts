import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller } from "@intentic/extension-api";
import { type FixRequest, FixRequestSchema, type FixResponse, type Snapshot } from "../wire.js";
import type { Service } from "./service.js";

/* THE VIEW'S DOORS, under /x/<id>: anyone who reaches the view reads it, an agent starts as whoever pressed and the
   daemon holds that to their access, and hiding a problem, which hides it for everybody, is a maintainer's. */

type Answer = Snapshot | FixResponse | { readonly ok: true } | { readonly error: string; readonly conversationId?: string };
const json = (body: Answer, status = 200): Response => Response.json(body, { status });
const GONE = `that problem is no longer open`;

const mayHide = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const fix = async (service: Service, id: string, request: FixRequest, caller: ExtensionCaller | undefined): Promise<Response> => {
    const attempt = await service.fix(id, request, caller);
    if (attempt === undefined) {
        return json({ error: GONE }, 404);
    }
    if (attempt.kind === `started`) {
        return json({ conversationId: attempt.conversationId });
    }
    // Never a 5xx, which the browser reads as the sandbox being down.
    return attempt.kind === `busy` ? json({ error: attempt.reason, conversationId: attempt.conversationId }, 409) : json({ error: attempt.reason }, 424);
};

export const routesOf =
    (service: Service, callerOf: (request: Request) => ExtensionCaller | undefined) =>
    async (request: Request): Promise<Response | undefined> => {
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
            if (line !== `POST problems` || id === undefined || extra !== undefined) {
                return undefined;
            }
            if (verb === `fix`) {
                const input = FixRequestSchema.safeParse(await request.json().catch(() => ({})));
                return input.success ? await fix(service, id, input.data, callerOf(request)) : json({ error: `a fix names an optional pick, mode and booking` }, 400);
            }
            if (verb === `hide` || verb === `show`) {
                if (!mayHide(callerOf(request))) {
                    return json({ error: `hiding a problem is for a maintainer of this sandbox` }, 403);
                }
                return (await service.hide(id, verb === `hide`)) ? json({ ok: true }) : json({ error: GONE }, 404);
            }
        } catch (error) {
            return json({ error: errorMessage(error) }, 500);
        }
        return undefined;
    };
