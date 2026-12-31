import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { Services } from "../../../composition.js";
import { statePath } from "../../../state-paths.js";
import { screenBrowserOpened } from "./screen-browser-gate.js";
import { type ScreenBrowserSites, screenBrowserSites } from "./screen-browser-sites.js";

// `system.screenBrowserAccess` and `system.setScreenBrowserAccess`, merged into the system routes: the owner's list of
// sites this sandbox's agents may use in the browser it shows on their screen (screen-browser-sites.ts). Owner-floored,
// and reached by no agent, panel, extension or control token (screen-browser.contract.ts). A write reaches every
// attached agent at once through the store's watchers (app-attach.ts). `opened` says whether there is such a browser yet
// (screen-browser-gate.ts screenBrowserOpened): the owner's page draws nothing before there is.

export const createScreenBrowserRoutes = (sites: () => ScreenBrowserSites, opened: () => Promise<boolean>) => {
    const i = implement(systemContract).$context<OrpcContext>();
    const answer = async (access: Promise<ScreenBrowserAccess>) => {
        const [resolved, isOpened] = await Promise.all([access, opened()]);
        return { ...resolved, opened: isOpened };
    };
    return {
        screenBrowserAccess: i.screenBrowserAccess.handler(() => answer(sites().get())),
        setScreenBrowserAccess: i.setScreenBrowserAccess.handler(({ input }) => answer(sites().set(input))),
    };
};

/** The two routes over this sandbox's own list and on-screen's profiles in its workspace. */
export const sandboxScreenBrowserRoutes = (services: Pick<Services, "workspace" | "grants">) =>
    createScreenBrowserRoutes(
        () => screenBrowserSites(services.grants),
        () => screenBrowserOpened(statePath(services.workspace.root, ".intentic/local/browser/")),
    );
