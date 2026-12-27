import type { Services } from "../../composition.js";
import type { CopyKind } from "../kind.js";
import { appKinds } from "./app-kinds.js";
import { contentKinds } from "./content-kinds.js";
import { setupKinds } from "./setup-kinds.js";

/** Every kind there is, in the order "Everything" puts them in place: what others rest on first, the largest last. */
export const copyKinds = (services: Services): readonly CopyKind[] => [
    // Secrets and accounts first: a connection or an automation names them.
    ...setupKinds(services),
    // An app may need what the environment installed.
    ...appKinds(services),
    // The largest, which nothing waits for.
    ...contentKinds(services),
];
