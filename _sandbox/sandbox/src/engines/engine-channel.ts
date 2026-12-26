import { cachedAsync } from "@intentic/base/held";
import type { EngineChannel, EngineId } from "@intentic/sandbox-contract/schemas/engines";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import { z } from "zod";
import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { ENGINE_DESCRIPTORS, engineDescriptor } from "./engine-descriptors.js";
import { type EngineState, isQuarantined } from "./engine-store.js";

// What upstream publishes is read straight from its registry (npm, GitHub releases, a vendor CDN's channel); what this project has blessed is
// a JSON file in the intentic repo, fetched raw and overridable by env. Neither read may throw: failure keeps the last
// good value or answers "nothing on offer", never breaking a running sandbox.

const LIST_URL = (): string => process.env["INTENTIC_ENGINES_LIST_URL"] ?? "https://raw.githubusercontent.com/intentic/intentic/main/engines.json";

// Refreshed hourly; the card's Update button reads the list directly, bypassing the wait.
const LIST_TTL_MS = 60 * 60_000;
const FETCH_TIMEOUT_MS = 15_000;
// One registry answer serves every read this long: an npm document runs to megabytes, GitHub allows 60 anonymous calls/h.
const PUBLISHED_TTL_MS = 10 * 60_000;

const BlessedEntrySchema = z.object({
    blessed: z.string(),
    // Floor upstream enforces itself; advisory here, shown when a turn dies on a version floor.
    minimum: z.string().optional(),
    notes: z.string().optional(),
    // The hash of each build of `blessed` of an engine fetched by address, keyed by upstream's word for the build, recorded
    // by the bumper in the same edit that blesses the version (_tools/scripts/engines/engine-pins.mjs). Optional, and
    // a key older daemons ignore: the entry is a non-strict object, so none of them refuses the list over it. One that
    // does not parse reads as absent instead of failing the whole list, which every other engine is read from too.
    sha256: z.record(z.string(), z.string()).optional().catch(undefined),
});
const BlessedListSchema = z.object({ engines: z.record(z.string(), BlessedEntrySchema) });
type BlessedEntry = z.infer<typeof BlessedEntrySchema>;

interface ListCache {
    readonly entries: Partial<Record<EngineId, BlessedEntry>>;
    readonly readAt: string;
    readonly etag?: string;
}

// The last list read, kept past its hour: the etag for the next conditional read, the card's read time, and the answer
// while a refresh fails. Only a read that landed makes it fresh, so a failed refresh is tried again on the next read.
let list: ListCache | undefined;
const freshList = cachedAsync<undefined, ListCache | undefined>({ ttlMs: LIST_TTL_MS, keep: (read) => read !== undefined });

// One upstream read; an unreachable or refusing server, or a body `read` throws on, is "could not ask", never a throw.
const askUpstream = async <T>(url: string, headers: Record<string, string>, read: (response: Response) => Promise<T | undefined>): Promise<T | undefined> => {
    try {
        return await read(await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers }));
    } catch {
        return undefined;
    }
};

const fetchList = (): Promise<ListCache | undefined> =>
    askUpstream(LIST_URL(), list?.etag === undefined ? {} : { "if-none-match": list.etag }, async (response) => {
        // 304 means the list is unchanged since last read; only the freshness stamp moves forward.
        if (response.status === 304 && list !== undefined) {
            return { ...list, readAt: new Date().toISOString() };
        }
        const parsed = response.ok ? BlessedListSchema.safeParse(await response.json()).data : undefined;
        if (parsed === undefined) {
            return undefined;
        }
        // Read by each engine's own key: one whose major the released daemons cannot drive is blessed under another.
        const entries = Object.fromEntries(
            ENGINE_DESCRIPTORS.flatMap((descriptor) => {
                const entry = parsed.engines[descriptor.listKey ?? descriptor.id];
                return entry === undefined ? [] : [[descriptor.id, entry]];
            }),
        );
        return { entries, readAt: new Date().toISOString(), ...opt("etag", response.headers.get("etag") ?? undefined) };
    });

// Keeps serving the last list read when a refresh fails.
export const blessedList = async (force = false): Promise<ListCache | undefined> => {
    const read = await freshList.get(
        undefined,
        async () => {
            const fetched = await fetchList();
            if (fetched !== undefined) {
                list = fetched;
            }
            return fetched;
        },
        { fresh: force },
    );
    return read ?? list;
};

const sameEntries = (left: ListCache | undefined, right: ListCache | undefined): boolean => JSON.stringify(left?.entries) === JSON.stringify(right?.entries);

/**
 * The list for a page: the last one read, at once, one past its hour read again behind it and said when it names other
 * versions. Only a daemon that has read none yet waits for it. What installs asks `blessedList`, which waits.
 */
export const shownList = async (): Promise<ListCache | undefined> => {
    const shown = list;
    const read = blessedList();
    if (shown === undefined) {
        return read;
    }
    void read.then((now) => (sameEntries(shown, now) ? undefined : publishRuntimeChange("engines")));
    return shown;
};

export const blessedEntry = async (id: EngineId): Promise<BlessedEntry | undefined> => (await blessedList())?.entries[id];

// The sha256 this repository recorded for this machine's build of an engine's version, which the install refuses a
// download to differ from. A hash belongs to the version blessed beside it and is never applied to another: a `latest`
// or `pinned` channel naming some other version has none, and neither does an engine whose registry (npm, Meta's
// manifest) carries its own.
export const recordedSha256 = async (id: EngineId, version: string): Promise<string | undefined> => {
    const { source } = engineDescriptor(id);
    if (source.kind !== "github-release" && source.kind !== "download") {
        return undefined;
    }
    const entry = await blessedEntry(id);
    return entry?.blessed === version ? entry.sha256?.[source.arch()] : undefined;
};

// Read time for the card; undefined means never reached, distinct from a list that blesses nothing.
export const blessedListReadAt = (): string | undefined => list?.readAt;
export const blessedListSource = (): string => LIST_URL();

// Test seam: clears both upstream caches so a suite can change what fetch answers between cases.
export const forgetUpstream = (): void => {
    list = undefined;
    freshList.clear();
    publishedCache.clear();
    lastPublished.clear();
};

interface Published {
    readonly latest?: string;
    readonly versions: readonly string[];
}

const askRegistry = (url: string, accept: string, read: (response: Response) => Promise<Published | undefined>): Promise<Published | undefined> =>
    askUpstream(url, { accept }, async (response) => (response.ok ? read(response) : undefined));

// A channel that names one version, its newest: older builds stay downloadable but are not listed anywhere.
const onlyVersion = (latest: string): Published => ({ latest, versions: [latest] });

const NpmDocumentSchema = z.object({ "dist-tags": z.object({ latest: z.string().optional() }).optional(), versions: z.record(z.string(), z.unknown()).default({}) });
const GithubReleasesSchema = z.array(z.object({ tag_name: z.string(), prerelease: z.boolean().optional(), draft: z.boolean().optional() }));
const MetaChannelSchema = z.object({ version: z.string().min(1) });

const askPublished = (id: EngineId): Promise<Published | undefined> => {
    const { source } = engineDescriptor(id);
    switch (source.kind) {
        case "npm":
            // The abbreviated document: dist-tags and version keys only, without each version's full manifest.
            return askRegistry(`https://registry.npmjs.org/${encodeURIComponent(source.package)}`, "application/vnd.npm.install-v1+json", async (response) => {
                const body = NpmDocumentSchema.parse(await response.json());
                return { ...opt("latest", body["dist-tags"]?.latest), versions: Object.keys(body.versions) };
            });
        case "github-release":
            return askRegistry(`https://api.github.com/repos/${source.repo}/releases?per_page=100`, "application/vnd.github+json", async (response) => {
                const releases = GithubReleasesSchema.parse(await response.json());
                const versions = releases.filter((release) => release.prerelease !== true && release.draft !== true).map((release) => release.tag_name.replace(/^v/, ""));
                // Newest first, so the first entry is `latest`, no extra request needed.
                return { ...opt("latest", versions[0]), versions };
            });
        case "download":
            return askRegistry(source.channel, "text/plain", async (response) => {
                const latest = (await response.text()).trim().split(/\s/)[0] ?? "";
                return /^\d+\.\d+\.\d+(?:-[A-Za-z0-9._]+)?$/.test(latest) ? onlyVersion(latest) : undefined;
            });
        case "meta-release":
            return askRegistry(source.channelUrl, "application/json", async (response) => onlyVersion(MetaChannelSchema.parse(await response.json()).version));
    }
};

// Concurrent readers share one request; an unreachable answer is not held, so the next read asks again.
const publishedCache = cachedAsync<EngineId, Published | undefined>({ ttlMs: PUBLISHED_TTL_MS, keep: (answer) => answer !== undefined });

// What upstream publishes for this engine, or undefined when upstream could not be reached; "no newer version" and "we
// could not ask" must not read the same.
const publishedVersions = async (id: EngineId, fresh = false): Promise<Published | undefined> => {
    const answer = await publishedCache.get(id, () => askPublished(id), { fresh });
    if (answer !== undefined) {
        lastPublished.set(id, answer);
    }
    return answer;
};

// What a registry last answered, however long ago, for a page (`shownList` says why).
const lastPublished = new Map<EngineId, Published>();
const shownVersions = async (id: EngineId): Promise<Published | undefined> => {
    const shown = lastPublished.get(id);
    const read = publishedVersions(id);
    if (shown === undefined) {
        return read;
    }
    void read.then((now) => (now === undefined || now.latest === shown.latest ? undefined : publishRuntimeChange("engines")));
    return shown;
};

// Lowest published version at or above the floor, the smallest step that clears it. Used by the card's Update-anyway
// action, which wants the least-unblessed version available.
export const lowestSatisfying = async (id: EngineId, floor: string): Promise<string | undefined> => {
    const descriptor = engineDescriptor(id);
    // Claude's floors are in the CLI's vocabulary, not npm's; the descriptor is responsible for the mapping.
    const satisfies = descriptor.satisfiesFloor ?? ((published: string, bound: string) => published === bound || isNewer(published, bound));
    // Fresh: the floor was raised by a refusal just now, which a held answer may predate.
    const upstream = await publishedVersions(id, true);
    return upstream?.versions
        .filter((version) => satisfies(version, floor) && descriptor.incompatible?.(version) === undefined)
        .toSorted((left, right) => (isNewer(left, right) ? 1 : -1))
        .at(0);
};

// What the channel says this engine should be on, given the owner's policy and the store's quarantine list. Quarantine
// is applied here, not at install time, so a version already refused is not offered on every check.
export const targetVersion = async (
    id: EngineId,
    channel: EngineChannel,
    state: EngineState,
    // Which reading of the list and the registry it goes by: a page's (`shown`) never waits for one it can do without.
    reading: "asked" | "shown" = "asked",
): Promise<string | undefined> => {
    const target = await targetOf(id, channel, reading);
    // A pin or a list naming a version this daemon cannot drive offers nothing, rather than an install that is refused.
    return target === undefined || isQuarantined(state, target) || engineDescriptor(id).incompatible?.(target) !== undefined ? undefined : target;
};

const targetOf = async (id: EngineId, channel: EngineChannel, reading: "asked" | "shown"): Promise<string | undefined> => {
    switch (channel.kind) {
        case "image": {
            return undefined;
        }
        case "pinned": {
            return channel.version;
        }
        case "latest": {
            return (await (reading === "shown" ? shownVersions(id) : publishedVersions(id)))?.latest;
        }
        case "blessed": {
            return reading === "shown" ? (await shownList())?.entries[id]?.blessed : (await blessedEntry(id))?.blessed;
        }
    }
};
