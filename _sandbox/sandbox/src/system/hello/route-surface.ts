import { join } from "node:path";
import { type RouteSurface, sandboxRouteSurface } from "@intentic/sandbox-contract";
import type { Logger } from "pino";
import { z } from "zod";
import { cacheFile } from "../../store/open-document.js";
import { contractBuildId } from "../../version.js";

// WHAT EVERY HELLO SAYS OF THIS BUILD'S ROUTES, KEPT FROM ONE START TO THE NEXT (2026-12-24). Working it out turns every
// schema of the contract into JSON Schema: 1.3 to 1.7 s of the daemon's one thread, asked for by the first browser to
// connect, which on a wake is while the boot steps want that thread to open the data routes. Its slices let them take
// turns with it, and every step then read as slow. It is a function of the build alone, so a build works it out once.

const KeptSchema = z.object({
    build: z.string(),
    surface: z.object({
        fingerprints: z.record(z.string(), z.string()),
        rawFingerprints: z.record(z.string(), z.string()),
        prints: z.record(z.string(), z.tuple([z.string(), z.string()])),
    }),
});
type Kept = z.infer<typeof KeptSchema>;

export interface RouteSurfaceSource {
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "warn">;
    readonly build?: () => string;
    readonly work?: () => Promise<RouteSurface>;
}

/** The surface as an earlier start of this same build kept it, else worked out now and kept. */
export const keptRouteSurface = async ({
    historyRoot,
    logger,
    build = contractBuildId,
    work = sandboxRouteSurface,
}: RouteSurfaceSource): Promise<RouteSurface> => {
    if (historyRoot === "") {
        return work();
    }
    const file = cacheFile<Kept | undefined>(join(historyRoot, "route-surface.json"), {
        parse: (raw) => KeptSchema.safeParse(raw).data,
        fallback: () => undefined,
    });
    const now = build();
    const kept = await file.read();
    if (kept?.build === now) {
        return kept.surface;
    }
    const surface = await work();
    // Not waited for: the hello has its answer, and one that is not kept is only worked out again.
    file.update(() => ({ build: now, surface: { ...surface } })).catch((error: unknown) =>
        logger.warn({ err: error }, "route surface: could not be kept, so the next start works it out again"),
    );
    return surface;
};

let surface: Promise<RouteSurface> | undefined;

/** keptRouteSurface, read once in this process: the first hello asks and every later one is handed the same answer. */
export const routeSurface = (source: RouteSurfaceSource): Promise<RouteSurface> =>
    (surface ??= keptRouteSurface(source).catch((error: unknown) => {
        surface = undefined;
        throw error;
    }));
