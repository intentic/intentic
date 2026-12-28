import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import type { PhoneFacts } from "@intentic/sandbox-contract/schemas/phone";
import { cleanName } from "../../capabilities/form";

// WHAT A DEVICE CALLS ITSELF, as the name its card would take: known only once it has connected, since nobody types it.
// Undefined while it has not said, or said nothing a name can be made of.

/** A computer's hostname, in the shape the Devices board folds two doors of one PC on: `<hostname>` for the computer's
 *  own system, `<hostname>-wsl-<distro>` for a distro inside it. */
export const computerOwnName = (facts: Pick<DeviceFacts, `hostname` | `wsl`> | undefined): string | undefined => {
    if (facts?.hostname === undefined) {
        return undefined;
    }
    return cleanName(facts.wsl === undefined ? facts.hostname : `${facts.hostname}-wsl-${facts.wsl.distro}`).toLowerCase() || undefined;
};

/** A phone's or a watch's model, as its person knows it ("Google Pixel 8"). */
export const phoneOwnName = (facts: Pick<PhoneFacts, `device`> | undefined): string | undefined =>
    facts === undefined ? undefined : cleanName(facts.device).toLowerCase() || undefined;
