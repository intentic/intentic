import { isObject, type Json } from "@intentic/sandbox-contract/protocol/tool-schemas/json";
import { listingIn, type ToolSchemaDialect } from "@intentic/sandbox-contract/protocol/tool-schemas/tool-schema-dialect";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { forwardHeaders, RESPONSE_REFRAMED } from "../../../http/forward-headers.js";
import { changedAnswer } from "../../../http/rpc-answers.js";
import type { RpcMessage } from "../turn-mounts.js";

/* A TURN'S TOOL LISTINGS, IN THE TURN'S DIALECT.

   A turn on a local model's server must be shown tool schemas that server's grammar converter reads, or one schema it
   refuses fails the request for the turn's whole tool set (grammar-subset.ts in the contract says which). What decides
   a turn's dialect is one function, `toolSchemaDialectOf` (tool-schema-dialect.ts there), called once where the turn is
   planned (turn-plan.ts). This is where the answer is applied, to every `tools/list` the daemon serves the turn:

   - at the MCP door (turn-mounts.routes.ts), which every runtime's servers pass: `listedIn` for the targets the door
     answers message by message (browsers, the daemon's own servers behind sdk-door.ts, peers, extension tools), and
     `forwardedIn` for the two it forwards whole (an extension's own endpoint, a remote server). The door reads the
     dialect off the turn's lease (TurnMounts.listIn).
   - on the Claude Code loop's in-process servers, which never pass the door (sdk-listing-dialect.ts).

   A turn that takes schemas as published ("as-is", every hosted model) pays nothing: each function returns what it
   was given. */

// A result as a server hands it over: an object, whatever it holds.
const Built = z.record(z.string(), z.unknown());

/**
 * A `tools/list` result a server in this process built, in the dialect. Read as the wire carries it: a live result
 * holds fields set to `undefined` (a tool with no title), which JSON drops. Undefined for what is no JSON at all.
 */
export const builtListingIn = (dialect: ToolSchemaDialect, result: z.infer<typeof Built>): Json | undefined => {
    const carried = parseJsonOr(JSON.stringify(result), undefined);
    return carried === undefined ? undefined : listingIn(dialect, carried);
};

/** The door's answer to one message: a `tools/list` result written in the dialect, every other answer as it came. */
export const listedIn = (dialect: ToolSchemaDialect | undefined, message: RpcMessage, answered: RpcMessage | undefined): RpcMessage | undefined => {
    if (dialect === undefined || dialect === "as-is" || message.method !== "tools/list") {
        return answered;
    }
    const built = Built.safeParse(answered?.result);
    const result = built.success ? builtListingIn(dialect, built.data) : undefined;
    return answered === undefined || result === undefined ? answered : { ...answered, result };
};

// One message of a forwarded answer. The request went to the server unread, so a listing is known by what it is: a
// result that holds `tools`, each a tool with an input schema; any other result is returned as it came.
const forwardedMessage =
    (dialect: ToolSchemaDialect) =>
    async (message: Json): Promise<Json> => {
        const result = isObject(message) ? message["result"] : undefined;
        return isObject(message) && isObject(result) ? { ...message, result: listingIn(dialect, result) } : message;
    };

/**
 * An exchange the door forwarded whole, with any tool listing in the server's answer written in the dialect: a JSON
 * body or an event stream alike (http/rpc-answers.ts). Only a POST carries an answer to a request; the GET stream a
 * client holds open carries the server's own notifications, and is left as it is.
 */
export const forwardedIn = async (dialect: ToolSchemaDialect | undefined, method: string, response: Response): Promise<Response> => {
    if (dialect === undefined || dialect === "as-is" || method !== "POST") {
        return response;
    }
    const body = await changedAnswer(response, forwardedMessage(dialect));
    return new Response(body, { status: response.status, headers: forwardHeaders(response.headers, RESPONSE_REFRAMED) });
};
