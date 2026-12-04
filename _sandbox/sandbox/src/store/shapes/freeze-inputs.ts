import { createHash } from "node:crypto";

// A clean freeze certified these exact inputs. The document keys and types are computed after source discovery and
// loading the registry, so a new definition, an import added or retargeted, and schemas built from file data all count.
// Each release names its day and the blobs at the records' paths (or their absence), in the order freeze visits them. A
// new or moved tag can therefore stamp a shape even on a land that changed only a route. Include the bytes being frozen
// (every record's: the shapes and the defaults) and the code that freezes them. Only record a stamp when freeze returned those same bytes. With no matching stamp
// (including one from an older writer), do the full freeze. The ignored checks file holds it beside its existing stamp.
// A stamp is only a digest of those inputs, so carrying one forward unchanged (a `--checks` run, which reads none of
// them) can never certify inputs it was not computed from: it merely keeps matching while they stay the same.
export const FREEZE_STAMP = "// freeze inputs: ";
export const freezeStamp = (
    records: readonly string[],
    current: ReadonlyMap<string, string>,
    releases: readonly { readonly tag: string; readonly day: string; readonly blob?: string; readonly defaults?: string }[],
    sources: readonly string[],
): string => {
    const inputs = JSON.stringify([records, [...current], releases, sources]);
    return `${FREEZE_STAMP}${createHash("sha256").update(inputs).digest("hex")}`;
};
