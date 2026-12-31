import type { PageName } from "@intentic/sandbox-contract/app-routes";
import type { BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { pageOf, type RouteRead } from "../../../lib/routes/links";

// What of a starting sandbox each page is drawn from (sandbox-contract boot-areas.ts), so the gate leaves the page that
// can already be used and stands in front of the rest. A page not named here is drawn from more than one part, and waits
// for the whole boot.
const AREA_OF: Partial<Record<PageName, BootArea>> = {
    workspace: `files`,
    terminal: `terminals`,
    sandboxSettings: `settings`,
    chat: `agents`,
    agents: `agents`,
    agent: `agents`,
    agentPage: `agents`,
    need: `agents`,
};

export const pageArea = (route: RouteRead): BootArea | undefined => {
    const shown = pageOf(route);
    return shown === undefined ? undefined : AREA_OF[shown];
};
