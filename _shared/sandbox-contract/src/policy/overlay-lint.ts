// What an environment overlay (a Dockerfile extending the sandbox image, plus the owner's approved custom section) may
// say, read by three checkers that each re-verify rather than trust the one before:
// - an extension's fragment may only be RUN/ENV, or an ARG with its value
// - the composed file's first instruction must pin the official image
// - a hosted sandbox's overlay is re-checked before any machine exists
// Pure text in, verdict out, no filesystem; ic's twin reads the same shape.

// The marker rebuild executors read runtime privileges from; nothing but the daemon's own code may write it.
const RUNTIME_DIRECTIVE = "intentic:runtime";

const OFFICIAL_SANDBOX_IMAGE = /^ghcr\.io\/intentic\/sandbox:\S+$/;

// The published sandbox image under any tag, the only base an overlay may extend.
export const isOfficialSandboxImage = (ref: string): boolean => OFFICIAL_SANDBOX_IMAGE.test(ref);

// The base the dogfood loop compiles from a working tree (`pnpm build:sandbox`). A sandbox on it is rebuilt from that
// checkout and never from the registry, which would replace the image rather than refresh it. Exactly this tag, not
// "any unpublished ref": a rollback pin is a local tag too, and updating off one is how a rolled-back sandbox rejoins
// its channel. ic's twin is DEV_TAG in _hosts/ic/src/sandbox/recreate/decide.blood.
export const DEV_SANDBOX_IMAGE = "intentic-sandbox:dev";

interface OverlayLine {
    readonly raw: string;
    // `body` is a line inside a `-continued instruction, which carries no keyword of its own.
    readonly kind: "blank" | "comment" | "instruction" | "body";
}

// Continuation-aware: a ` at the end of any line, comments included, makes the next line a body line.
const overlayLines = (content: string): OverlayLine[] => {
    let continued = false;
    return content.split("\n").map((raw) => {
        const line = raw.trim();
        const wasContinued = continued;
        continued = line.endsWith("\\");
        const kind = line === "" ? "blank" : line.startsWith("#") ? "comment" : wasContinued ? "body" : "instruction";
        return { raw, kind };
    });
};

const FROM = /^from\s+(\S+)/i;
const RUN_OR_ENV = /^(run|env)\s/i;
// A build-time variable with its value written beside it, the way the image's own packs pin a version
// (`ARG DOCKER_VERSION=29.10.1`, which the bump scripts rewrite in place). No builder passes an overlay build arguments,
// and requiring the value keeps a bare `ARG NAME` from ever reading one that a builder might pass later.
const ARG_WITH_VALUE = /^arg\s+[A-Za-z_][A-Za-z0-9_]*=\S/i;

/** Whether one instruction line (trimmed, its keyword first) is a step an overlay may carry: RUN, ENV, or ARG with a value. */
export const isOverlayStep = (line: string): boolean => RUN_OR_ENV.test(line) || ARG_WITH_VALUE.test(line);

// An extension fragment may only install and set variables (RUN/ENV/ARG with a value): FROM is refused since the daemon
// owns the base pin, and the runtime directive is refused anywhere, even in a comment, since an out-of-band executor
// greps for it.
export const invalidExtensionFragment = (content: string): string | undefined => {
    for (const { raw, kind } of overlayLines(content)) {
        if (raw.includes(RUNTIME_DIRECTIVE)) {
            return raw;
        }
        if (kind === "instruction" && !isOverlayStep(raw.trim())) {
            return raw;
        }
    }
    return undefined;
};

// The image a composed overlay extends: the first instruction, when it is a FROM.
export const overlayBase = (content: string): string | undefined => {
    const first = overlayLines(content).find((line) => line.kind === "instruction");
    return first === undefined ? undefined : FROM.exec(first.raw.trim())?.[1];
};

// Whether the overlay's first instruction pins it to the official sandbox image.
export const hasOfficialBase = (content: string): boolean => {
    const base = overlayBase(content);
    return base !== undefined && isOfficialSandboxImage(base);
};

// A whole composed overlay: one leading FROM on the official image, then RUN, ENV and valued ARG only. Comments pass (the
// runtime directive included, since it's meant to be read from here); no instruction at all is refused.
export const lintOverlay = (content: string): string | undefined => {
    let first = true;
    for (const { raw, kind } of overlayLines(content)) {
        if (kind !== "instruction") {
            continue;
        }
        const line = raw.trim();
        if (first) {
            first = false;
            const base = FROM.exec(line)?.[1];
            if (base === undefined || !isOfficialSandboxImage(base)) {
                return raw;
            }
            continue;
        }
        if (!isOverlayStep(line)) {
            return raw;
        }
    }
    return first ? "" : undefined;
};

// Rewrites only the first FROM; everything else stays byte-identical. The hash an executor checks is over the
// owner-approved content, not this rewrite, so it stays the reviewed one across bases.
export const rewriteOverlayBase = (content: string, base: string): string => {
    let done = false;
    return overlayLines(content)
        .map(({ raw, kind }) => {
            if (done || kind !== "instruction") {
                return raw;
            }
            done = true;
            return FROM.test(raw.trim()) ? raw.replace(FROM, `FROM ${base}`) : raw;
        })
        .join("\n");
};
