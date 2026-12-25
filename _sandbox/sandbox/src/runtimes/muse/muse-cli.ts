import { engineMissing } from "../../agent/providers/provider-module.js";
import { ensureEngineBinary } from "../../engines/engine-install.js";
import { engineBinary } from "../../engines/engine-resolve.js";

// Muse Code is closed source with no redistribution grant, so no published image carries it: a turn on the Muse loop
// installs the pack's pin into the engine store the first time it needs one, and the owner's own overlay bakes it once a
// Meta account is on disk (minted-provider.ts `packs`). Resolved through the engine store first, then the image's PATH,
// where the pack puts it.

export const MUSE_CLI_MISSING = engineMissing("Muse Code", "Muse Code");

// The binary a Muse host runs, or undefined when neither the store nor the image has one.
export const museCli = (): Promise<string | undefined> => engineBinary("muse");

export const ensureMuseCli = (): Promise<string> => ensureEngineBinary("muse", "Muse Code");
