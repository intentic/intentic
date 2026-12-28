import { refuse } from "@intentic/contract-serve";
import { siteIcon } from "../../fixture/browsing/bookmarks";
import { demoRegistry } from "../../fixture/registry";
import {
    addCapability,
    capabilityList,
    capabilityStatus,
    dismissRecommendation,
    loginCapability,
    mintSshKey,
    probeCapability,
    remoteRefs,
    removeCapability,
    renameCapability,
    setCapabilitySecret,
} from "./capabilities";
import { type Doors, okAfter } from "../doors";
import { relabelHost } from "../machine/pairedComputers";
import { relabelPhone } from "../machine/peers";
import { phoneStaysFor } from "../machine/phoneRules.handler";
import { certificateRequest, deviceSignInStart, deviceSignInWait, mcpAuthCheck, mcpSignInStart, mcpSignInWait } from "./connectionSignIns";

// The connections, over the capability store (daemon/capabilities.ts): every write the Connections page sends changes
// what its next read says, and an add streams its apply.
export const capabilitiesDoors = {
    list: () => capabilityList(),
    // The icons the sites with no tile of their own serve; X and Reddit wear their tile's logo.
    icons: () => ({
        icons: [
            { icon: siteIcon(`A`, `#2f6f5e`), connections: [`brand`] },
            { icon: siteIcon(`in`, `#0a66c2`), connections: [`linkedin`] },
            { icon: siteIcon(`M`, `#d93025`), connections: [`gmail-support`] },
            { icon: siteIcon(`I`, `#1f8ded`), connections: [`intercom`] },
            { icon: siteIcon(`S`, `#635bff`), connections: [`stripe-ops`] },
            { icon: siteIcon(`G`, `#24292f`), connections: [`github-ops`] },
        ],
    }),
    status: ({ id }) => capabilityStatus(id),
    add: (capability) => addCapability(capability),
    probe: (capability) => probeCapability(capability),
    sshKey: () => mintSshKey(),
    remove: ({ id }) => {
        const stays = phoneStaysFor(id);
        return stays === undefined ? okAfter(() => removeCapability(id)) : refuse(stays, 409);
    },
    rename: ({ id, to }) =>
        okAfter(() => {
            renameCapability(id, to);
            relabelHost(id, to);
            relabelPhone(id, to);
        }),
    setSecret: ({ id, value }) => okAfter(() => setCapabilitySecret(id, value)),
    // Every registry URL answers the same joined data; the real route would clone a repo and read two JSON files from it.
    marketplace: () => demoRegistry(),
    // Asked of no remote: each repository advertises a stable main, next and three release tags.
    refs: ({ url }) => remoteRefs(url),
    dismiss: ({ entry }) => okAfter(() => dismissRecommendation(entry)),
    login: ({ id }) => loginCapability(id),
    // A form's own sign-ins and key requests, answered with no provider behind them (connectionSignIns.ts).
    mcpAuth: ({ url }) => mcpAuthCheck(url),
    mcpSignIn: ({ url }) => mcpSignInStart(url),
    mcpSignInWait: ({ flow }) => mcpSignInWait(flow),
    deviceSignIn: () => deviceSignInStart(),
    deviceSignInWait: ({ flow }) => deviceSignInWait(flow),
    certificateRequest: (input) => certificateRequest(input),
} satisfies Doors<`capabilities`>;
