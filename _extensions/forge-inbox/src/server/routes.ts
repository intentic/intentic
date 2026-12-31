import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller } from "@intentic/extension-api";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { type Detail, FixRequestSchema, type Item, type ItemAction, ItemActionSchema, ScannersRequestSchema, ScannersVerbSchema, type Snapshot, WriteRequestSchema } from "../wire.js";
import { ActionRefused, type Service } from "./service.js";

/* THE VIEW'S DOORS, under /x/<id>: the snapshot and an item read whole are reads anyone who reaches the view may make; a
   press that writes on the forge (comment, close, reopen, merge, GitHub's dependency alerts switched on) is held to a
   maintainer of this sandbox, since it lands in a project other people read, under the owner's own account; Fix or Review with agent starts the turn as whoever
   pressed, and the sandbox holds that to their own access (POST /agent's collaborator floor), as Problems' and the
   Pipelines board's Fix do. Nothing else writes: not this backend on a round, not an agent. */

// Everything a door answers.
type Answer = Snapshot | Detail | FileDiff | { readonly error: string; readonly conversationId?: string } | { readonly conversationId: string } | { readonly ok: true };
const json = (body: Answer, status = 200): Response => Response.json(body, { status });

// A person at the maintainer floor or above, or nobody on a sandbox that runs without sign-in.
const mayWrite = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const FORBIDDEN = `writing on the forge from here, under the connected account, is for a maintainer of this sandbox`;

// A refusal in the reader's terms: the press's own (409), or the forge's or the daemon's (an agent that would not start,
// a comment the forge turned away). Never a 5xx (424 instead): between here and the browser a 500 or 502-599 reads as
// the sandbox itself being down, and the forge's own words would never reach the row.
const refused = (error: Error): Response => json({ error: error.message }, error instanceof ActionRefused ? 409 : 424);

const bodyOf = async (request: Request): Promise<Parameters<typeof FixRequestSchema.safeParse>[0]> => request.json().catch(() => ({}));

export const routesOf = (service: Service, callerOf: (request: Request) => ExtensionCaller | undefined) => {
    const write = async (item: Item, action: Exclude<ItemAction, `fix`>, request: Request): Promise<Response> => {
        const input = WriteRequestSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: `a write carries at most a comment and a head commit` }, 400);
        }
        const body = input.data.body?.trim();
        if (action === `comment`) {
            if (body === undefined || body === ``) {
                return json({ error: `a comment needs words` }, 400);
            }
            await service.comment(item, body);
        } else if (action === `close`) {
            await service.close(item, body === `` ? undefined : body);
        } else if (action === `reopen`) {
            await service.reopen(item);
        } else {
            await service.merge(item, input.data.sha);
        }
        return json({ ok: true });
    };

    const press = async (request: Request, id: string, verb: string): Promise<Response> => {
        const action = ItemActionSchema.safeParse(verb);
        if (!action.success) {
            return json({ error: `no such press` }, 404);
        }
        const caller = callerOf(request);
        if (action.data !== `fix` && !mayWrite(caller)) {
            return json({ error: FORBIDDEN }, 403);
        }
        const item = await service.item(id);
        if (item === undefined) {
            return json({ error: `the forge no longer lists that as open; read the board again` }, 404);
        }
        if (!item.actions.includes(action.data)) {
            return json({ error: `this ${item.kind === `issue` ? `issue` : `pull request`} takes no "${action.data}" now` }, 409);
        }
        if (action.data !== `fix`) {
            return write(item, action.data, request);
        }
        const input = FixRequestSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: `an agent's start names an optional pick, mode and booking` }, 400);
        }
        const attempt = await service.fix(item, input.data, caller);
        if (attempt.kind === `refused`) {
            throw new Error(attempt.reason);
        }
        return attempt.kind === `busy` ? json({ error: attempt.reason, conversationId: attempt.conversationId }, 409) : json({ conversationId: attempt.conversationId });
    };

    const scanners = async (request: Request, asked: string): Promise<Response> => {
        const verb = ScannersVerbSchema.safeParse(asked);
        if (!verb.success) {
            return json({ error: `no such press` }, 404);
        }
        if (!mayWrite(callerOf(request))) {
            return json({ error: FORBIDDEN }, 403);
        }
        const input = ScannersRequestSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: `the press names the repositories it is about` }, 400);
        }
        await service.scanners(verb.data, input.data.repos);
        return json({ ok: true });
    };

    const detail = async (id: string): Promise<Response> => {
        const item = await service.item(id);
        return item === undefined ? json({ error: `the forge no longer lists that as open; read the board again` }, 404) : json(await service.detail(item));
    };

    // Only a path the pull request changes: the browser names one off the list it was given, never a file of its own.
    const file = async (id: string, path: string | null): Promise<Response> => {
        const item = await service.item(id);
        const read = item === undefined || path === null ? undefined : await service.file(item, path);
        return read === undefined ? json({ error: `the pull request no longer changes that file; read the board again` }, 404) : json(read);
    };

    return async (request: Request): Promise<Response | undefined> => {
        const { pathname, searchParams } = new URL(request.url);
        const [, head, id, verb, extra] = pathname.split(`/`).map((segment) => decodeURIComponent(segment));
        try {
            if (head === `snapshot` && id === undefined && request.method === `GET`) {
                return json(await service.snapshot());
            }
            if (head === `refresh` && id === undefined && request.method === `POST`) {
                await service.refresh();
                return json(await service.snapshot());
            }
            if (head === `scanners` && id !== undefined && verb === undefined && request.method === `POST`) {
                return await scanners(request, id);
            }
            if (head === `items` && id !== undefined && verb === `detail` && extra === undefined && request.method === `GET`) {
                return await detail(id);
            }
            if (head === `items` && id !== undefined && verb === `file` && extra === undefined && request.method === `GET`) {
                return await file(id, searchParams.get(`path`));
            }
            if (head === `items` && id !== undefined && verb !== undefined && extra === undefined && request.method === `POST`) {
                return await press(request, id, verb);
            }
        } catch (error) {
            return refused(error instanceof Error ? error : new Error(errorMessage(error)));
        }
        return undefined;
    };
};
