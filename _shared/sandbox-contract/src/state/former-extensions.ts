/* FIRST-PARTY EXTENSIONS THAT BECAME PART OF ANOTHER, by their own id and the one they are in now. An id outlives its
   extension: a service was given its public address (`/door/<id>/…`), an access names it, and what it kept is under it.
   Every reader of an id a file or somebody outside may still hold reads it through here; a stored document that is keyed
   by one, or names one, converts it in its own history. A line is added, never removed: an address is out there for good. */
const FORMER_EXTENSIONS: Readonly<Record<string, string>> = {
    // PostHog's findings, and the checks and feeds of what runs: one board since 2026-12-31.
    "intentic.product-health": "intentic.problems",
    "intentic.operations": "intentic.problems",
};

/** The extension an id means now: its own, unless it became part of another. */
export const extensionNow = (id: string): string => (Object.hasOwn(FORMER_EXTENSIONS, id) ? (FORMER_EXTENSIONS[id] ?? id) : id);

/** Every id an extension answers to besides its own. */
export const formerIdsOf = (id: string): readonly string[] => Object.keys(FORMER_EXTENSIONS).filter((former) => FORMER_EXTENSIONS[former] === id);

/** A list of extensions by the ids they have now, each once. */
export const extensionsNow = (ids: readonly string[]): string[] => [...new Set(ids.map(extensionNow))];
