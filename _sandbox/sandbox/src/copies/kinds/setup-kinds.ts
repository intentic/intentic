import type { Services } from "../../composition.js";
import type { CopyKind } from "../kind.js";
import { aiAccountKind } from "./ai-account-kind.js";
import { automationKind } from "./automation-kind.js";
import { connectionKind } from "./connection-kind.js";
import { environmentKind } from "./environment-kind.js";
import { extensionKind } from "./extension-kind.js";
import { instructionsKind } from "./instructions-kind.js";
import { roleKind } from "./role-kind.js";
import { secretKind } from "./secret-kind.js";
import { settingsKind } from "./settings-kind.js";
import { skillKind } from "./skill-kind.js";
import { workflowKind } from "./workflow-kind.js";

/** How agents work here and what they reach: accounts, connections, secrets, instructions, tools. */
export const setupKinds = (services: Services): readonly CopyKind[] => [
    // Connections and automations name secrets.
    secretKind(services),
    // An extension brings kinds of connection.
    extensionKind(services),
    connectionKind(services),
    aiAccountKind(services),
    instructionsKind(services),
    skillKind(services),
    // Models are named by the accounts and connections that serve them.
    settingsKind(services),
    // A role names skills and connections; a workflow's steps and an automation are given to roles.
    roleKind(services),
    workflowKind(services),
    automationKind(services),
    // After what adds steps of its own to the image, so the image is brought in step once with everything in it.
    environmentKind(services),
];
