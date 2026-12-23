import { procedure } from "../protocol/route-meta.js";
import { ScreenBrowserAccessWriteSchema, ScreenBrowserAnswerSchema } from "../schemas/screen-browser.js";

// AGENTS IN THE SANDBOX'S BROWSER ON THE OWNER'S SCREEN (schemas/screen-browser.ts): the sites the owner lets this
// sandbox's agents use in it. Part of the system contract (system.contract.ts spreads these in), kept in a module
// of its own beside the screen apps routes.

// The box itself, as every system route: no control token reaches these whatever the floor.
const systemRoute = procedure.meta({ control: "never" });

// The owner's alone: the browser holds what they sign into. Never the agent's token (no `agent`), an operator panel's
// (`panel: false`, a process an agent can start) or an extension's (`extension: false`, code an agent can write).
const OWNER_ONLY = { floor: "owner", panel: false, extension: false } as const;

export const screenBrowserRoutes = {
    screenBrowserAccess: systemRoute
        .route({
            method: "GET",
            path: "/system/screen/browser-access",
            summary: "Which sites agents may use in the sandbox's browser on your screen",
            description:
                "The sites you let this sandbox's agents use in the browser it shows on your screen, whether you paused them all, and whether it ever opened one there. No site until you add one: an agent connected to that browser sees and acts only on pages of these sites and the blank pages it opens itself.",
        })
        .meta(OWNER_ONLY)
        .output(ScreenBrowserAnswerSchema),
    setScreenBrowserAccess: systemRoute
        .route({
            method: "PUT",
            path: "/system/screen/browser-access",
            summary: "Choose which sites agents may use in the sandbox's browser on your screen",
            description:
                "Writes the whole list, so send every site you want kept. A site covers its subdomains (github.com covers docs.github.com). Pausing keeps the list and keeps every agent out until you resume. An agent connected now loses the pages you took away at once.",
        })
        .meta(OWNER_ONLY)
        .input(ScreenBrowserAccessWriteSchema)
        .output(ScreenBrowserAnswerSchema),
};
