import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import type { ScreenBrowserSites } from "./screen-browser-sites.js";

// `system.screenBrowserAccess` and `system.setScreenBrowserAccess`, merged into the system routes: the owner's list of
// sites this sandbox's agents may use in the browser it shows on their screen (screen-browser-sites.ts). Owner-floored,
// and reached by no agent, panel, extension or control token (screen-browser.contract.ts). A write reaches every
// attached agent at once through the store's watchers (app-attach.ts).

export const createScreenBrowserRoutes = (sites: () => ScreenBrowserSites) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        screenBrowserAccess: i.screenBrowserAccess.handler(() => sites().get()),
        setScreenBrowserAccess: i.setScreenBrowserAccess.handler(({ input }) => sites().set(input)),
    };
};
