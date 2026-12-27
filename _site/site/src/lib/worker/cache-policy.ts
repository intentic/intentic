// How long a browser keeps a file without asking again. The asset layer says `max-age=0, must-revalidate` for all of
// them, so a second visit asked about every font, picture and script before it drew. Pages stay on that answer.

// A name carrying its content's hash: Astro's whole output folder, and what sits directly in the demo's (its folders
// below, the wallpapers and plates, are copied under plain names).
const HASHED = /^\/(?:_astro\/.+|demo\/assets\/[^/]+-[\w-]{8}\.\w+)$/u;
// Kept under one name while the bytes may change with a deploy: a day, then used once more while the new one is fetched.
const NAMED = /^\/(?:demo\/)?(?:fonts|assets)\/.+\.\w+$/u;

/** The `cache-control` for a file at `pathname`, or undefined where the asset layer's own answer stands. */
export function cacheControlFor(pathname: string, status: number): string | undefined {
    // A miss under a hashed address is a file the next deploy may bring back; only what was found is kept.
    if (status !== 200 && status !== 206 && status !== 304) {
        return undefined;
    }
    if (HASHED.test(pathname)) {
        return "public, max-age=31536000, immutable";
    }
    return NAMED.test(pathname) ? "public, max-age=86400, stale-while-revalidate=604800" : undefined;
}
