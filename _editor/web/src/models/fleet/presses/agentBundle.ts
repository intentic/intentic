import { RAW_JSON_ROUTES } from "@intentic/sandbox-contract/protocol/raw/raw-json-routes";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { sandboxJsonAt } from "../../../client/sandbox/sandboxClient";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { saveBlob } from "../../../lib/files/saveBlob";
import type { AgentReach } from "../agentActions";

// ONE CONVERSATION'S DEBUG BUNDLE (sandbox-contract schemas/diagnostics.ts), saved as one JSON file: its record, its
// timeline and the sandbox's log lines about it, for somebody looking into a problem from outside the sandbox it ran in.
// Read at the press, never cached: it is what the sandbox knows at that moment.

const BUNDLE = `GET /fleet/{handle}/bundle` as const;

/** The file it is saved as: the conversation's id, so bundles from one sandbox never share a name. */
const bundleFileName = (id: string): string => `${id}-bundle.json`;

/**
 * Reads the bundle from the sandbox the conversation runs in (`at`, as the board's other presses name another of the
 * reader's sandboxes; undefined is the active one) and saves it. Answers the file's name.
 */
export const downloadBundle = async (id: string, at: AgentReach = undefined): Promise<string> => {
    const bundle =
        at === undefined
            ? await sandboxRaw(BUNDLE, { params: { handle: id } })
            : await sandboxJsonAt(at, rawRouteUrl(BUNDLE, { handle: id }), RAW_JSON_ROUTES[BUNDLE].output);
    const name = bundleFileName(id);
    saveBlob(new Blob([`${JSON.stringify(bundle, undefined, 2)}\n`], { type: `application/json` }), name);
    return name;
};
