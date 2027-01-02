import { posix, win32 } from "node:path";
import { isInside } from "@intentic/base/contained";
import { STATE_DIR } from "@intentic/constants";

/* PLACES THE FILE TOOLS KEEP OUT OF, EVEN INSIDE THE ALLOWED FOLDERS (2026-11-24). Reads need no switch, and the allowed
   folders are the whole home folder unless the owner narrowed them, so read_file reached SSH keys, cloud credentials,
   browser profiles and this agent's own link tokens with nothing on the card saying so. These places are refused to
   read, list, write, copy and trash alike (policy.ts `assertPath`), after links are resolved, and on Windows and macOS
   without regard to case. An owner who wants one reached names it, or a folder inside it, as a line of "Folders it may
   touch": a home folder that holds it does not count, since that is what an unnarrowed card already reads as.
   The provider-key import (the daemon's migrations/provider-keys.ts) reads `.hermes`, `.openclaw`, `.codex/auth.json`,
   `.gemini/.env` and `.local/share/opencode/auth.json` with read_file, so none of those is listed here. */

export interface ProtectedPlace {
    readonly path: string;
    // What it holds, as a refusal names it.
    readonly holds: string;
}

const rulesOf = (platform: NodeJS.Platform): typeof posix => (platform === "win32" ? win32 : posix);

// Every platform's places at once, under this home: a name that does not exist here protects nothing and costs a lookup.
// Windows' own folders come from its environment where it says them, as an installer that moved them would.
export const protectedPlaces = (
    home: string,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
): ProtectedPlace[] => {
    const { join } = rulesOf(platform);
    const at = (holds: string, ...paths: string[]): ProtectedPlace[] => paths.map((path) => ({ path, holds }));
    const roaming = env["APPDATA"] || join(home, "AppData", "Roaming");
    const local = env["LOCALAPPDATA"] || join(home, "AppData", "Local");
    const support = join(home, "Library", "Application Support");
    const configs = [...new Set([join(home, ".config"), ...(env["XDG_CONFIG_HOME"] ? [env["XDG_CONFIG_HOME"]] : [])])];
    const inConfig = (...names: string[]): string[] => configs.flatMap((config) => names.map((name) => join(config, name)));
    return [
        ...at("SSH keys", join(home, ".ssh")),
        ...at("GnuPG keys", join(home, ".gnupg")),
        ...at("AWS credentials", join(home, ".aws")),
        ...at("Azure credentials", join(home, ".azure")),
        ...at("Google Cloud credentials", ...inConfig("gcloud"), join(roaming, "gcloud")),
        ...at("Kubernetes credentials", join(home, ".kube")),
        ...at("Docker registry credentials", join(home, ".docker", "config.json")),
        ...at("saved logins", join(home, ".netrc"), join(home, "_netrc")),
        ...at("Git credentials", join(home, ".git-credentials"), ...inConfig(join("git", "credentials"))),
        ...at("database passwords", join(home, ".pgpass"), join(roaming, "postgresql", "pgpass.conf")),
        ...at("Claude Code's sign-in", join(home, ".claude", ".credentials.json")),
        // The link tokens (machine/device.json), the sync SSH key, the keyring's vault and its own browsers' profiles.
        ...at("intentic's own credentials", join(home, STATE_DIR)),
        ...at(
            "the system keychain",
            join(home, "Library", "Keychains"),
            join(home, ".local", "share", "keyrings"),
            join(home, ".local", "share", "kwalletd"),
        ),
        ...at(
            "a browser profile",
            ...inConfig(
                "google-chrome",
                "google-chrome-beta",
                "google-chrome-unstable",
                "chromium",
                "microsoft-edge",
                "microsoft-edge-beta",
                "microsoft-edge-dev",
                "BraveSoftware",
            ),
            join(home, ".mozilla", "firefox"),
            join(home, "snap", "firefox", "common", ".mozilla", "firefox"),
            join(home, "snap", "chromium", "common", "chromium"),
            ...["org.mozilla.firefox", "com.google.Chrome", "org.chromium.Chromium", "com.microsoft.Edge", "com.brave.Browser"].map((app) =>
                join(home, ".var", "app", app),
            ),
            ...["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "Microsoft Edge", "BraveSoftware", "Firefox"].map((name) =>
                join(support, ...name.split("/")),
            ),
            ...[
                "Google/Chrome",
                "Google/Chrome Beta",
                "Google/Chrome SxS",
                "Chromium",
                "Microsoft/Edge",
                "Microsoft/Edge Beta",
                "Microsoft/Edge Dev",
                "BraveSoftware",
            ].map((name) => join(local, ...name.split("/"))),
            join(roaming, "Mozilla", "Firefox"),
        ),
        ...at(
            "Windows' saved credentials",
            ...[roaming, local].flatMap((dir) => [join(dir, "Microsoft", "Credentials"), join(dir, "Microsoft", "Vault")]),
            join(roaming, "Microsoft", "Protect"),
        ),
    ];
};

// Whether a Windows path has any alternate data stream suffix or segment-trailing dot/space that `asWindowsOpens` strips.
const needsWindowsOpenRewrite = (path: string): boolean => {
    const len = path.length;
    for (let i = 0; i < len; i += 1) {
        const code = path.charCodeAt(i);
        if (code === 47) {
            return true;
        }
        if (code === 58 && i >= 2) {
            return true;
        }
        if ((code === 46 || code === 32) && (i + 1 === len || path.charCodeAt(i + 1) === 92)) {
            return true;
        }
    }
    return false;
};

// Windows opens `.ssh.`, `.ssh ` and `.ssh::$DATA` as `.ssh`, so each name is compared as Windows would open it: no
// stream suffix, no trailing dots or spaces. A realpath settles this for a name that exists; this is for one that
// does not yet (a write that would create `~/.ssh./authorized_keys`).
const asWindowsOpens = (path: string): string => {
    if (!needsWindowsOpenRewrite(path)) {
        return path;
    }
    return path
        .split(/[\\/]/)
        .map((name, index) => (index === 0 ? name : name.replace(/:.*$/, "").replace(/[. ]+$/, "")))
        .join("\\");
};

// Whether a path is already resolved for `platform` (absolute, no empty/`.`/`..` segments, no trailing separator past root).
const isCleanAbsolute = (path: string, win: boolean): boolean => {
    const len = path.length;
    if (len === 0) {
        return false;
    }
    let start: number;
    if (win) {
        if (len < 3 || path.charCodeAt(1) !== 58 || path.charCodeAt(2) !== 92) {
            return false;
        }
        const drive = path.charCodeAt(0);
        if (!((drive >= 65 && drive <= 90) || (drive >= 97 && drive <= 122))) {
            return false;
        }
        if (len === 3) {
            return true;
        }
        start = 3;
    } else {
        if (path.charCodeAt(0) !== 47) {
            return false;
        }
        if (len === 1) {
            return true;
        }
        start = 1;
    }
    const sep = win ? 92 : 47;
    if (path.charCodeAt(len - 1) === sep) {
        return false;
    }
    let segStart = start;
    for (let i = start; i <= len; i += 1) {
        const c = i === len ? sep : path.charCodeAt(i);
        if (win && c === 47) {
            return false;
        }
        if (c === sep) {
            const segLen = i - segStart;
            if (segLen === 0) {
                return false;
            }
            if (segLen === 1 && path.charCodeAt(segStart) === 46) {
                return false;
            }
            if (segLen === 2 && path.charCodeAt(segStart) === 46 && path.charCodeAt(segStart + 1) === 46) {
                return false;
            }
            segStart = i + 1;
        }
    }
    return true;
};

/** Canonical path form for prefix containment on `platform` (resolved, Windows stream/dot-normalized, case-folded on NTFS/APFS). */
export const normalizePlatformPath = (path: string, platform: NodeJS.Platform = process.platform): string => {
    const win = platform === "win32";
    const formed = win ? asWindowsOpens(path) : path;
    const resolved = isCleanAbsolute(formed, win) ? formed : (win ? win32 : posix).resolve(formed);
    return win || platform === "darwin" ? resolved.toLowerCase() : resolved;
};

/** Containment on two paths already normalized by `normalizePlatformPath`. */
export const normalizedInside = (outer: string, inner: string, sepCode: number): boolean => {
    if (inner === outer) {
        return true;
    }
    if (!inner.startsWith(outer)) {
        return false;
    }
    return outer.charCodeAt(outer.length - 1) === sepCode || inner.charCodeAt(outer.length) === sepCode;
};

const countSeps = (path: string, sepCode: number): number => {
    let count = 0;
    for (let i = 0; i < path.length; i += 1) {
        if (path.charCodeAt(i) === sepCode) {
            count += 1;
        }
    }
    return count;
};

interface CompiledPlace {
    readonly place: ProtectedPlace;
    readonly index: number;
    readonly openedBy: readonly string[];
}

/**
 * Compiled protected-place lookup for callers that check thousands of paths against one set of places and roots
 * (policy.ts `fenceOf`, browse `findFiles`/`listFolder`). Walks ancestor prefixes of the normalized target in O(depth)
 * Map lookups instead of scanning every protected place with `path.relative`.
 */
export const createProtectedMatcher = (
    places: readonly ProtectedPlace[],
    roots: readonly string[],
    platform: NodeJS.Platform = process.platform,
): ((real: string) => ProtectedPlace | undefined) => {
    const win = platform === "win32";
    const sepCode = win ? 92 : 47;
    const sep = win ? "\\" : "/";
    const normRoots = roots.map((root) => normalizePlatformPath(root, platform));
    const byPath = new Map<string, CompiledPlace>();
    let maxSeps = 0;
    for (let index = 0; index < places.length; index += 1) {
        const place = places[index]!;
        const normPlace = normalizePlatformPath(place.path, platform);
        if (byPath.has(normPlace)) {
            continue;
        }
        let fullyOpened = false;
        const openedBy: string[] = [];
        for (const root of normRoots) {
            if (root === normPlace) {
                fullyOpened = true;
                break;
            }
            if (normalizedInside(normPlace, root, sepCode)) {
                openedBy.push(root);
            }
        }
        if (fullyOpened) {
            continue;
        }
        byPath.set(normPlace, { place, index, openedBy });
        const seps = countSeps(normPlace, sepCode);
        if (seps > maxSeps) {
            maxSeps = seps;
        }
    }
    if (byPath.size === 0) {
        return () => undefined;
    }

    const isBlocked = (hit: CompiledPlace, normReal: string): boolean => {
        for (const root of hit.openedBy) {
            if (normalizedInside(root, normReal, sepCode)) {
                return false;
            }
        }
        return true;
    };

    return (real: string): ProtectedPlace | undefined => {
        const norm = normalizePlatformPath(real, platform);
        let best: CompiledPlace | undefined;
        const consider = (prefix: string): void => {
            const hit = byPath.get(prefix);
            if (hit !== undefined && (best === undefined || hit.index < best.index) && isBlocked(hit, norm)) {
                best = hit;
            }
        };
        // Check root prefix (`/` on POSIX, `c:\` on Windows) first when applicable.
        let cursor: number;
        let seenSeps: number;
        if (win) {
            if (norm.length >= 3 && norm.charCodeAt(1) === 58 && norm.charCodeAt(2) === 92) {
                consider(norm.slice(0, 3));
                cursor = 3;
                seenSeps = 1;
            } else if (norm.startsWith("\\\\")) {
                // UNC share root (`\\server\share\` as win32.resolve formats it).
                const serverEnd = norm.indexOf("\\", 2);
                const shareEnd = serverEnd === -1 ? -1 : norm.indexOf("\\", serverEnd + 1);
                if (shareEnd !== -1) {
                    consider(norm.slice(0, shareEnd + 1));
                    cursor = shareEnd + 1;
                    seenSeps = 4;
                } else {
                    cursor = 0;
                    seenSeps = 0;
                }
            } else {
                cursor = 0;
                seenSeps = 0;
            }
        } else if (norm.charCodeAt(0) === 47) {
            consider("/");
            cursor = 1;
            seenSeps = 1;
        } else {
            cursor = 0;
            seenSeps = 0;
        }
        // Walk each separator up to maxSeps (plus the full path itself if within maxSeps).
        while (seenSeps <= maxSeps && cursor < norm.length) {
            const next = norm.indexOf(sep, cursor);
            if (next === -1) {
                consider(norm);
                break;
            }
            if (next > cursor) {
                consider(norm.slice(0, next));
            }
            cursor = next + 1;
            seenSeps += 1;
        }
        return best?.place;
    };
};

// Paths compared as this platform's disks name them: without case on NTFS and on APFS as macOS formats it.
const comparer = (platform: NodeJS.Platform) => {
    const options = { platform, foldCase: platform === "win32" || platform === "darwin" };
    const form = (path: string): string => (platform === "win32" ? asWindowsOpens(path) : path);
    return (outer: string, inner: string): boolean => isInside(form(outer), form(inner), options);
};

// Cache normalized place paths per (places array, platform) so repeated assertPath calls against placesNow() do not
// re-normalize all 52 places on every file check.
interface NormalizedPlaces {
    readonly platform: NodeJS.Platform;
    readonly sepCode: number;
    readonly items: readonly { readonly place: ProtectedPlace; readonly norm: string }[];
}
const normalizedCache = new WeakMap<readonly ProtectedPlace[], NormalizedPlaces>();

const normalizedPlacesOf = (places: readonly ProtectedPlace[], platform: NodeJS.Platform): NormalizedPlaces => {
    const cached = normalizedCache.get(places);
    if (cached !== undefined && cached.platform === platform) {
        return cached;
    }
    const entry: NormalizedPlaces = {
        platform,
        sepCode: platform === "win32" ? 92 : 47,
        items: places.map((place) => ({ place, norm: normalizePlatformPath(place.path, platform) })),
    };
    normalizedCache.set(places, entry);
    return entry;
};

// The place `real` is inside that no root opens, or undefined. A root opens a place when it is that place or a folder
// inside it, and then only for what is inside that root. `roots` are the allowed folders as resolved, links followed.
export const protectedAt = (
    real: string,
    places: readonly ProtectedPlace[],
    roots: readonly string[],
    platform: NodeJS.Platform = process.platform,
): ProtectedPlace | undefined => {
    const { items, sepCode } = normalizedPlacesOf(places, platform);
    const normReal = normalizePlatformPath(real, platform);
    let normRoots: string[] | undefined;
    for (const { place, norm } of items) {
        if (!normalizedInside(norm, normReal, sepCode)) {
            continue;
        }
        normRoots ??= roots.map((root) => normalizePlatformPath(root, platform));
        if (!normRoots.some((root) => normalizedInside(norm, root, sepCode) && normalizedInside(root, normReal, sepCode))) {
            return place;
        }
    }
    return undefined;
};

// The places inside a folder about to be taken whole (packed for a copy, moved to the trash) that no root opens all of:
// opening part of one does not open the rest of it to a tar of its parent.
export const protectedWithin = (
    folder: string,
    places: readonly ProtectedPlace[],
    roots: readonly string[],
    platform: NodeJS.Platform = process.platform,
): ProtectedPlace[] => {
    const inside = comparer(platform);
    return places.filter((place) => inside(folder, place.path) && !roots.some((root) => inside(root, place.path) && inside(place.path, root)));
};
