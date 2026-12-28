import { spawn } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { webStream } from "@intentic/base/web-stream";
import {
    RUNNER_FILES_DOOR_HEADER,
    RUNNER_FILES_PACK_HEADER,
    type RunnerFilesRequest,
    RunnerFilesRequestSchema,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import { conversationFence } from "../../auth/caller-fence.js";
import { conversationTurnReader } from "../../auth/scope/turn-reader.js";
import type { Services } from "../../composition.js";
import { worktreesRootOf } from "../../conversations/recall/fleet-overlap.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { placedOnRunner } from "../fleet/runner-fleet.routes.js";
import { type BringSource, bringSource } from "./bring-source.js";
import { bytesOf, packEntries, packOf, type Walked, walkFolder, weightOf } from "./bring-pack.js";

/* THE PARENT'S FILES DOOR FOR ITS RUNNERS (2026-12-28). A runner's copy of the workspace is what git carries, so a turn
   placed there found `refs/` empty and every artifact, ignored file and other conversation's checkout gone; turns fetched
   a reference's source from GitHub again, or did without. Nothing is synced ahead of a turn: the shelf here held 45 GB in
   50 clones, most turns open none of it, and what a turn does need it can name. So it asks here, by the path a turn
   running here would read, with the `bring` command (bin/bring, through bring.routes.ts on the runner), and gets that
   path alone.

   Read only, and the trust is the fleet door's (fleet/runner-fleet.routes.ts): the runner's own bearer, for a
   conversation this sandbox placed on that runner. What may be asked for is bring-source.ts's. */

type RunnerFilesDeps = Pick<Services, "runners" | "agents" | "members" | "ownerEmail" | "workspace" | "logger"> & {
    readonly agentWorktrees: Pick<Services["agentWorktrees"], "conversationDir">;
};

// How long a listing may measure before it answers with the sizes it has.
const MEASURE_MS = 20_000;
// An answer names at most this many entries of a folder.
const LISTED_MAX = 2000;

const headers = { [RUNNER_FILES_DOOR_HEADER]: "1" };
const said = (c: Context<AppEnv>, message: string, status: 400 | 403 | 404 | 413 | 422): Response => c.json({ ok: false, message }, status, headers);

const sizeWords = (bytes: number): string => {
    const units = ["B", "KB", "MB", "GB", "TB"];
    const step = Math.min(units.length - 1, bytes < 1000 ? 0 : Math.floor(Math.log10(bytes) / 3));
    const value = bytes / 1000 ** step;
    return `${value >= 100 || step === 0 ? Math.round(value) : value.toFixed(1)} ${units[step]}`;
};

// What each direct child of a folder takes on disk, by name: those `du` reached in time.
const childSizes = async (folder: string, signal: AbortSignal): Promise<ReadonlyMap<string, number>> => {
    // allow(process-tiers): the sizes du reached by its timeout are the answer, which exec throws away when it times out.
    const child = spawn("nice", ["-n", "10", "du", "--null", "--block-size=1", "--max-depth=1", "--", folder], {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: MEASURE_MS,
        signal,
    });
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => {
        text += chunk.toString();
    });
    await new Promise<void>((resolve) => {
        // a listing without sizes still lists
        child.once("error", () => resolve());
        child.once("close", () => resolve());
    });
    return new Map(
        text.split("\0").slice(0, -1).map((record) => {
            const tab = record.indexOf("\t");
            return [basename(record.slice(tab + 1)), Number(record.slice(0, tab))] as const;
        }),
    );
};

interface Asked {
    readonly conversationId: string;
    readonly request: RunnerFilesRequest;
    readonly source: BringSource;
    readonly folder: boolean;
}

// The request behind the door, its path found and allowed; otherwise the answer that refuses it.
const askedOf = async (services: RunnerFilesDeps, c: Context<AppEnv>): Promise<Asked | Response> => {
    const placed = await placedOnRunner(services, c, RUNNER_FILES_DOOR_HEADER);
    if (placed instanceof Response) {
        return placed;
    }
    // a body that is not JSON is refused as one that does not say what it asks for
    const parsed = RunnerFilesRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
        return said(c, "The files door takes a path as JSON.", 400);
    }
    const verdict = await bringSource(
        {
            workspaceRoot: services.workspace.root,
            worktreesRoot: worktreesRootOf(services.agentWorktrees),
            fence: conversationFence(services.agents.entry(placed)?.identity),
            reads: await conversationTurnReader(services, placed),
        },
        parsed.data.path,
    );
    if (!verdict.ok) {
        return said(c, verdict.why, verdict.status);
    }
    const stats = await lstat(verdict.source.real).catch(undefinedIfMissing);
    if (stats === undefined) {
        return said(c, `${parsed.data.path} is not in the sandbox this runner works for either.`, 404);
    }
    if (!stats.isFile() && !stats.isDirectory()) {
        return said(c, `${parsed.data.path} is neither a file nor a folder.`, 422);
    }
    return { conversationId: placed, request: parsed.data, source: verdict.source, folder: stats.isDirectory() };
};

const listed =
    (services: RunnerFilesDeps) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const asked = await askedOf(services, c);
        if (asked instanceof Response) {
            return asked;
        }
        const { real } = asked.source;
        if (!asked.folder) {
            return c.json({ ok: true, entries: [{ name: basename(real), kind: "file", bytes: (await lstat(real)).size }], more: 0 }, 200, headers);
        }
        const found = (await readdir(real, { withFileTypes: true })).toSorted((left, right) => (left.name < right.name ? -1 : 1));
        const sizes = await childSizes(real, c.req.raw.signal);
        const entries = await Promise.all(
            found.slice(0, LISTED_MAX).map(async (entry) => {
                const kind = entry.isDirectory() ? "folder" : entry.isSymbolicLink() ? "link" : "file";
                // a file gone since the listing is named without a size
                const bytes = kind === "folder" ? sizes.get(entry.name) : (await lstat(join(real, entry.name)).catch(() => undefined))?.size;
                return { name: entry.name, kind, ...(bytes === undefined ? {} : { bytes }) };
            }),
        );
        return c.json({ ok: true, entries, more: Math.max(0, found.length - LISTED_MAX) }, 200, headers);
    };

// What an asked path holds: a folder walked, a file itself.
const walkOf = async ({ request, source, folder }: Asked, signal: AbortSignal): Promise<Walked> =>
    folder
        ? await walkFolder(source.real, { git: source.shelf && request.git !== false, have: request.have, signal })
        : { kind: "file", entries: [{ path: basename(source.real), kind: "file", bytes: (await lstat(source.real)).size }], withheld: [], rebuilt: [] };

// Why a pack over the asked limit is not sent, with where its bytes are, so the next ask can be smaller or knowingly as big.
const overLimit = (path: string, walked: Walked, limitBytes: number): string => {
    const { gitBytes, children } = weightOf(walked.entries);
    const history = gitBytes > limitBytes / 10 ? `, ${sizeWords(gitBytes)} of it git history (--no-git leaves that out)` : "";
    return (
        `${path} is ${sizeWords(bytesOf(walked.entries))}${history}, over the ${sizeWords(limitBytes)} limit, so nothing was sent. ` +
        `Largest in it: ${children.map(([name, bytes]) => `${name} ${sizeWords(bytes)}`).join(", ")}. ` +
        "Ask for the part you need, or for all of it with a higher --limit."
    );
};

const packed =
    (services: RunnerFilesDeps) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const asked = await askedOf(services, c);
        if (asked instanceof Response) {
            return asked;
        }
        const { conversationId, request, source } = asked;
        let walked: Walked;
        try {
            walked = await walkOf(asked, c.req.raw.signal);
        } catch (error) {
            return said(c, `${request.path} could not be read whole: ${errorMessage(error)}.`, 422);
        }
        const pack = packOf(walked);
        if (request.limitBytes !== undefined && pack.bytes > request.limitBytes) {
            return said(c, overLimit(request.path, walked, request.limitBytes), 413);
        }
        services.logger.info({ conversationId, path: request.path, files: pack.files, bytes: pack.bytes }, "runner files door: handing a path over");
        const archive = packEntries(source.real, walked, (why) =>
            services.logger.warn({ conversationId, path: request.path, from: dirname(source.real), stderr: why }, "runner files door: the archive was broken off"),
        );
        return new Response(webStream<Uint8Array>(Readable.toWeb(archive)), {
            headers: {
                ...headers,
                [RUNNER_FILES_PACK_HEADER]: encodeURIComponent(JSON.stringify(pack)),
                "content-type": "application/zstd",
                "cache-control": "no-store",
            },
        });
    };

export const runnerFilesRawRoutes = defineRawRoutes((services: RunnerFilesDeps) => ({
    "POST /system/runners/files/list": listed(services),
    "POST /system/runners/files/pack": packed(services),
}));
