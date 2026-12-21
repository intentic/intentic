/* WHAT APT SAYS WHILE IT WORKS, read for an install's progress (2026-12-21). apt-get writes machine-readable lines to
   the descriptor `-o APT::Status-Fd=<n>` names, one per step: `dlstatus:<file>:<percent>:<words>` while it downloads
   (the percent counts bytes over the whole download), `pmstatus:<package>:<percent>:<words>` while dpkg unpacks and
   sets up, and `pmerror:`/`dlerror:` when a step fails. `--print-uris` lists what a download would fetch, one
   `'<url>' <file> <bytes> <hash>` line per archive, which is where the total comes from. Pure. */

export type AptStatus =
    | { readonly kind: "download"; readonly percent: number; readonly words: string }
    | { readonly kind: "install"; readonly item: string; readonly percent: number; readonly words: string }
    | { readonly kind: "error"; readonly item: string; readonly words: string };

const STATUS = /^(dlstatus|pmstatus|dlconffile|pmconffile):([^:]*):([^:]*):(.*)$/;
// An error's item can hold a colon of its own (`gimp:amd64`): it runs up to the first `:<percent>:`.
const ERROR = /^(?:dlerror|pmerror):(.*?):([0-9.]+):(.*)$/;

const percentOf = (text: string): number => {
    const value = Number(text);
    return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
};

/** One status line, or undefined for anything else apt writes there. */
export const parseAptStatus = (line: string): AptStatus | undefined => {
    const error = ERROR.exec(line.trim());
    if (error !== null) {
        return { kind: "error", item: error[1] ?? "", words: (error[3] ?? "").trim() };
    }
    const match = STATUS.exec(line.trim());
    if (match === null) {
        return undefined;
    }
    const [, kind, item = "", value = "", words = ""] = match;
    if (kind === "dlstatus") {
        return { kind: "download", percent: percentOf(value), words: words.trim() };
    }
    if (kind === "pmstatus") {
        return { kind: "install", item, percent: percentOf(value), words: words.trim() };
    }
    // A conffile question cannot be asked here (noninteractive), so it is no step of its own.
    return undefined;
};

export interface AptDownload {
    readonly bytes: number;
    readonly files: number;
}

/** The bytes and archives `apt-get install --print-uris` would fetch: nothing, when everything is here already. */
export const downloadOf = (printed: string): AptDownload => {
    let bytes = 0;
    let files = 0;
    for (const line of printed.split("\n")) {
        const match = /^'[^']+'\s+\S+\s+(\d+)\s/.exec(line.trim());
        if (match?.[1] !== undefined) {
            bytes += Number(match[1]);
            files += 1;
        }
    }
    return { bytes, files };
};

/** The lines of apt's output worth showing a person for a failure: its `E:` lines, else the last few it wrote. */
export const aptFailure = (output: string, fallback: string): string => {
    const lines = output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    const errors = lines.filter((line) => line.startsWith("E:") || line.startsWith("dpkg: error"));
    const said = (errors.length > 0 ? errors.slice(-3) : lines.slice(-3)).join(" ");
    return (said === "" ? fallback : said).slice(0, 480);
};

/** The packages `apt-get -s autoremove` would take out: the dependencies nothing installed by hand needs any more. */
export const autoRemovable = (simulated: string): ReadonlySet<string> => {
    const packages = new Set<string>();
    for (const line of simulated.split("\n")) {
        const match = /^Remv\s+(\S+)/.exec(line.trim());
        if (match?.[1] !== undefined) {
            packages.add(match[1]);
        }
    }
    return packages;
};
