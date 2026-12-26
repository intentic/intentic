import { checks as agentChecks, owner as agentOwner, type TurnJournalDeps } from "../agent/invariant.js";
import { checks as agentsChecks, owner as agentsOwner, type FleetRegistryDeps } from "../conversations/invariant.js";
import { checks as capabilityChecks, owner as capabilityOwner, type ManifestSecretDeps } from "../capabilities/invariant.js";
import { checks as cursorChecks, type CommandGuardDeps, owner as cursorOwner } from "../runtimes/cursor/invariant.js";
import { checks as engineChecks, owner as engineOwner } from "../engines/invariant.js";
import { checks as exitChecks, type ExitInvariantDeps, owner as exitOwner } from "../exit/invariant.js";
import { checks as netdiskChecks, type NetdiskInvariantDeps, owner as netdiskOwner } from "../netdisk/invariant.js";
import { checks as peerChecks, owner as peerOwner, type PeerRegistryDeps } from "../peers/invariant.js";
import { checks as areaChecks, owner as areaOwner, type AreaRosterDeps } from "../areas/invariant.js";
import { checks as accessChecks, owner as accessOwner, type AccessRosterDeps } from "../access/invariant.js";
import type { InvariantRegistry } from "./invariants.js";

// The one list wiring invariant companions to the registry; system/invariant.ts is excluded (main.ts registers it once
// it knows this process's role).

type DaemonInvariantDeps = TurnJournalDeps &
    FleetRegistryDeps &
    ManifestSecretDeps &
    ExitInvariantDeps &
    NetdiskInvariantDeps &
    PeerRegistryDeps &
    AreaRosterDeps &
    AccessRosterDeps &
    CommandGuardDeps;

export const registerDaemonInvariants = (registry: InvariantRegistry, deps: DaemonInvariantDeps): void => {
    registry.register(agentOwner, agentChecks(deps));
    registry.register(agentsOwner, agentsChecks(deps));
    registry.register(capabilityOwner, capabilityChecks(deps));
    registry.register(exitOwner, exitChecks(deps));
    registry.register(netdiskOwner, netdiskChecks(deps));
    registry.register(peerOwner, peerChecks(deps));
    registry.register(cursorOwner, cursorChecks(deps));
    registry.register(areaOwner, areaChecks(deps));
    registry.register(accessOwner, accessChecks(deps));
    // Read their subjects off module state and the volume rather than off a service.
    registry.register(engineOwner, engineChecks());
};
