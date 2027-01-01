import { parseJsonWith } from "@intentic/base/json";
import { computerFilesContract } from "@intentic/sandbox-contract/contracts/computer-files.contract";
import { type ComputerFileInput, ComputerFileInputSchema, FIND_MS } from "@intentic/sandbox-contract/schemas/computer-files";
import { DEVICE_FEATURE_FILE_BROWSE } from "@intentic/sandbox-contract/schemas/hosts";
import { implement, ORPCError } from "@orpc/server";
import type { Context } from "hono";
import type { AppEnv, OrpcContext } from "../../app-env.js";
import { noteAudit } from "../../audit/audit-http.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { DEVICE_ANSWER_MARGIN_MS } from "../../peers/device-call-deadline.js";
import { contentTypeForPath, parseByteRange } from "../../workspace/files/workspace-files-download.js";
import { deviceClientFor } from "../devices/device-tool-relay.js";
import { assertPerson } from "./assert-person.js";
import { within } from "./copy-stream.js";
import { askComputer, type OpenedSpan, openComputerFileAt } from "./open-computer-file.js";

/* A PERSON LOOKING FOR A FILE ON ONE OF THE OWNER'S COMPUTERS (computer-files.contract.ts): its folders, a search by
   name, and one file's bytes behind a ticket. For a person with Full access and nobody else, as a remote screen is: a
   program's credential is refused whatever its tier. The computer holds every path to the folders its card allows. */

type ComputerFilesServices = Pick<Services, "auth" | "hostHub" | "mediaTickets">;

const BROWSE = [{ feature: DEVICE_FEATURE_FILE_BROWSE, to: "show its files" }] as const;
// A folder on a network drive that went away is what a listing waits on longest.
const LIST_DEADLINE_MS = 30_000;

const TICKET_PREFIX = "computer-file:";
const bindingOf = ({ computer, path }: ComputerFileInput): string => `${TICKET_PREFIX}${JSON.stringify({ computer, path })}`;
const boundFile = (bound: string | undefined): ComputerFileInput | undefined =>
    bound?.startsWith(TICKET_PREFIX) === true ? parseJsonWith(bound.slice(TICKET_PREFIX.length), ComputerFileInputSchema) : undefined;

export const createComputerFilesRoutes = (services: ComputerFilesServices) => {
    const i = implement(computerFilesContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async ({ input: { computer, path }, context }) => {
            assertPerson(services, context);
            const client = deviceClientFor(services, computer, BROWSE);
            return await askComputer(computer, client.listFolder(path === undefined ? {} : { path }, within(LIST_DEADLINE_MS)));
        }),
        search: i.search.handler(async ({ input: { computer, query }, context, signal }) => {
            assertPerson(services, context);
            const client = deviceClientFor(services, computer, BROWSE);
            return await askComputer(computer, client.findFiles({ query }, within(FIND_MS + DEVICE_ANSWER_MARGIN_MS, signal)));
        }),
        // Opened once here, so a file that cannot be read is refused in words rather than by a broken picture or download.
        ticket: i.ticket.handler(async ({ input, context }) => {
            assertPerson(services, context);
            noteAudit({ target: input.computer, details: { path: input.path } });
            await (await openComputerFileAt(services, input.computer, input.path, 0)).close();
            return services.mediaTickets.mint(bindingOf(input), undefined, context.identity?.email);
        }),
    };
};

// An SVG opened as a page of its own would run what is in it on this sandbox's address; drawn as a picture it never does.
const contentHeaders = (name: string): Record<string, string> => {
    const type = contentTypeForPath(name);
    return type === "image/svg+xml"
        ? { "Content-Type": type, "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" }
        : { "Content-Type": type };
};

// The byte a range starts at when it says one (`bytes=500-`), so a player's window is opened once, in place.
const startOf = (range: string | undefined): number => Number(/^bytes=(\d{1,15})-/.exec(range?.trim() ?? "")?.[1] ?? 0);

/** The file opened where `range` starts. A range past the end, or counted from it, is only known with the size, so the
 *  file is opened at its beginning to learn that. */
const openedFor = async (
    services: ComputerFilesServices,
    { computer, path }: ComputerFileInput,
    range: string | undefined,
): Promise<{ readonly file: OpenedSpan; readonly at: number }> => {
    const at = startOf(range);
    if (at > 0) {
        // refused there for being past the end is told from every other refusal by opening it at its beginning
        const file = await openComputerFileAt(services, computer, path, at).catch(() => undefined);
        if (file !== undefined) {
            return { file, at };
        }
    }
    const file = await openComputerFileAt(services, computer, path, 0);
    const asked = parseByteRange(range, file.size);
    if (asked === "unsatisfiable" || asked.start === 0) {
        return { file, at: 0 };
    }
    const [, reopened] = await Promise.all([file.close(), openComputerFileAt(services, computer, path, asked.start)]);
    return { file: reopened, at: asked.start };
};

/** GET /computer-files/raw?ticket=[&download=1]: the ticketed file's bytes, in ranges, inline or as an attachment. The
 *  computer is asked again for every one, so a folder its owner closed since is closed to the ticket too. */
export const computerFileRoute =
    (services: ComputerFilesServices) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const bound = boundFile(services.mediaTickets.bound(c.req.query("ticket") ?? ""));
        if (bound === undefined) {
            return c.json({ error: "this link has expired; open the file again" }, 401);
        }
        const header = c.req.header("range");
        try {
            const { file, at } = await openedFor(services, bound, header);
            const range = parseByteRange(header, file.size);
            if (range === "unsatisfiable" || range.start !== at) {
                await file.close();
                return c.body(null, 416, { "Content-Range": `bytes */${file.size}` });
            }
            const headers: Record<string, string> = {
                ...contentHeaders(file.name),
                "Content-Length": String(file.size === 0 ? 0 : range.end - range.start + 1),
                "Accept-Ranges": "bytes",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            };
            if (range.partial) {
                headers["Content-Range"] = `bytes ${range.start}-${range.end}/${file.size}`;
            }
            if (c.req.query("download") !== undefined) {
                headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`;
            }
            if (file.size === 0) {
                await file.close();
                return c.body(null, 200, headers);
            }
            return c.body(file.read(range.end + 1), range.partial ? 206 : 200, headers);
        } catch (error) {
            if (error instanceof ORPCError) {
                return Response.json({ error: error.message }, { status: error.status });
            }
            throw error;
        }
    };

export const computerFilesRawRoutes = defineRawRoutes((services: ComputerFilesServices) => ({
    "GET /computer-files/raw": computerFileRoute(services),
}));
