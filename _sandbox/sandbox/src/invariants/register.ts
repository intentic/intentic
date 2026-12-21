import { checks as agentChecks, owner as agentOwner, type TurnJournalDeps } from "../agent/invariant.js";
import { checks as agentsChecks, owner as agentsOwner, type FleetRegistryDeps } from "../conversations/invariant.js";
import { checks as capabilityChecks, owner as capabilityOwner, type ManifestSecretDeps } from "../capabilities/invariant.js";
import { type ChildLedgerDeps, checks as childrenChecks, owner as childrenOwner } from "../agent/subagents/invariant.js";
import { checks as cursorChecks, type CommandGuardDeps, owner as cursorOwner } from "../runtimes/cursor/invariant.js";
import { checks as derivedChecks, owner as derivedOwner } from "../derived/invariant.js";
import { checks as engineChecks, owner as engineOwner } from "../engines/invariant.js";
import { checks as exitChecks, type ExitInvariantDeps, owner as exitOwner } from "../exit/invariant.js";
import { checks as hostChecks, owner as hostOwner } from "../hosts/invariant.js";
import { checks as nativeAppsChecks, owner as nativeAppsOwner } from "../native-apps/invariant.js";
import { checks as needsChecks, owner as needsOwner } from "../needs/invariant.js";
import { checks as netdiskChecks, type NetdiskInvariantDeps, owner as netdiskOwner } from "../netdisk/invariant.js";
import { checks as offloadChecks, owner as offloadOwner } from "../offload/invariant.js";
import { checks as peerChecks, owner as peerOwner, type PeerRegistryDeps } from "../peers/invariant.js";
import { checks as phoneChecks, owner as phoneOwner } from "../phones/invariant.js";
import { checks as orgChecks, owner as orgOwner } from "../org/invariant.js";
import { checks as runnerChecks, owner as runnerOwner } from "../runners/invariant.js";
import { checks as linkChecks, owner as linkOwner } from "../links/invariant.js";
import { checks as s2sChecks, owner as s2sOwner } from "../s2s/invariant.js";
import { checks as areaChecks, owner as areaOwner, type AreaRosterDeps } from "../areas/invariant.js";
import { checks as accessChecks, owner as accessOwner, type AccessRosterDeps } from "../access/invariant.js";
import { checks as fenceChecks, owner as fenceOwner } from "../fences/invariant.js";
import { checks as runtimeChecks, owner as runtimeOwner } from "../runtimes/invariant.js";
import { checks as seamChecks, owner as seamOwner } from "../seams/invariant.js";
import { checks as workloadChecks, owner as workloadOwner } from "../workload/invariant.js";
import { checks as tunnelChecks, owner as tunnelOwner } from "../tunnel/invariant.js";
import { checks as webextChecks, owner as webextOwner } from "../webext/invariant.js";
import type { InvariantRegistry } from "./invariants.js";

// The one list wiring invariant companions to the registry, so an unregistered companion is visible to the gate.
// system/invariant.ts is excluded (main.ts registers it once it knows this process's role); a companion with no
// checks is still registered, since owners() means "answered", not "has checks".

export type DaemonInvariantDeps = TurnJournalDeps &
    ChildLedgerDeps &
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
    registry.register(childrenOwner, childrenChecks(deps));
    // Read their subjects off module state and the volume rather than off a service.
    registry.register(hostOwner, hostChecks());
    registry.register(webextOwner, webextChecks());
    registry.register(runnerOwner, runnerChecks());
    registry.register(linkOwner, linkChecks());
    registry.register(s2sOwner, s2sChecks());
    registry.register(needsOwner, needsChecks());
    registry.register(offloadOwner, offloadChecks());
    registry.register(phoneOwner, phoneChecks());
    registry.register(orgOwner, orgChecks());
    registry.register(engineOwner, engineChecks());
    registry.register(derivedOwner, derivedChecks());
    registry.register(nativeAppsOwner, nativeAppsChecks());
    registry.register(fenceOwner, fenceChecks());
    registry.register(runtimeOwner, runtimeChecks());
    registry.register(seamOwner, seamChecks());
    registry.register(workloadOwner, workloadChecks());
    registry.register(tunnelOwner, tunnelChecks());
};
