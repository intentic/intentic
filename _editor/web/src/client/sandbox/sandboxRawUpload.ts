import { parseJsonOr } from "@intentic/base/json";
import { RAW_JSON_ROUTES, type RawBytesRouteKey, type RawJsonOutput, type RawJsonRouteKey } from "@intentic/sandbox-contract/protocol/raw/raw-json-routes";
import { rawRoutePath } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { answerParseOptions } from "./daemon/answerParse";
import { folderRefusal } from "./daemon/folderRefusal";
import { sandboxUpload } from "./sandboxClient";
import { staleDaemonReason } from "./useDaemonRoutes";

interface UploadOptions {
    readonly query?: Readonly<Record<string, string>>;
    readonly onProgress?: (loaded: number) => void;
    readonly signal?: AbortSignal;
    readonly at?: string;
    readonly whole?: boolean;
    readonly encoding?: `gzip` | undefined;
}

const upload = (key: RawBytesRouteKey, body: Blob, opts: UploadOptions): Promise<string> => {
    const { query, ...rest } = opts;
    const search = query === undefined ? `` : `?${new URLSearchParams(query).toString()}`;
    return sandboxUpload(`${rawRoutePath(key)}${search}`, body, rest);
};

// A `bytes` route's upload with progress: the body goes up in parts (or whole, for a tar the caller keeps to about one
// part's size) over the upload client's own transport, since a fetch reports no progress and a stalled one has no
// watchdog. The same route table names it, so the path is spelled once; `at` aims it at another sandbox of the account.
export async function sandboxRawUpload(key: RawBytesRouteKey, body: Blob, opts: UploadOptions = {}): Promise<void> {
    await upload(key, body, opts);
}

// The same upload, sent whole, for a route whose answer is the work's own (a plan read off a bundle): parsed with the
// route's output schema as sandboxRaw parses it, and refused up front where sandboxRaw would refuse it, by a daemon that
// predates the route or a folder window's sidecar that never has it.
export async function sandboxRawUploadAnswer<Key extends RawBytesRouteKey>(
    key: Key,
    body: Blob,
    opts: Omit<UploadOptions, `whole` | `encoding`> = {},
): Promise<RawJsonOutput<Key>> {
    const lacking = folderRefusal(key);
    if (lacking !== undefined) {
        throw lacking;
    }
    const stale = staleDaemonReason(key);
    if (stale !== undefined) {
        throw new Error(stale);
    }
    const route: { readonly output: (typeof RAW_JSON_ROUTES)[RawJsonRouteKey][`output`] } = RAW_JSON_ROUTES[key];
    const answer = parseJsonOr(await upload(key, body, { ...opts, whole: true }), undefined);
    // SAFETY: the route's own output schema parsed the answer, and RawJsonOutput is that schema's output for this key.
    return route.output.parse(answer, answerParseOptions(key)) as RawJsonOutput<Key>;
}
