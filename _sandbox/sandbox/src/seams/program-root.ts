// WHERE THE RUNNING PROGRAM LIES (2026-12-31). The image has it at its own places (`/opt/sandbox`, `/opt/castd`, …). One that netd
// switched to without a new container (_hosts/ic/src/sandbox/switching.blood) has the same places under a folder of its own,
// `/opt/intentic/programs/<id>`, and must find its own files there and not the image's, which are another release's. Read off where
// this module was loaded from, so it is right for every process that runs the program's code.

const INSTALLED = "/opt/sandbox/dist/";

/** The folder the program at `module` has its places under; empty where they are the image's own, and in a checkout. */
export const programRootOf = (module: string): string => {
    const at = module.indexOf(INSTALLED);
    return at > 0 ? module.slice(0, at) : "";
};

const ROOT = programRootOf(import.meta.filename);

/** Where the running program has what the image has at `place`, an absolute path. */
export const programPath = (place: string): string => `${ROOT}${place}`;

// The link that names whichever program runs (_sandbox/netd/crates/netd/src/switching.blood).
const CURRENT = "/opt/intentic/programs/current";

/** The same for what outlives this daemon with the path in its hands (a terminal's PATH): it leads into the program of then. */
export const lastingProgramPath = (place: string): string => (ROOT === "" ? place : `${CURRENT}${place}`);
