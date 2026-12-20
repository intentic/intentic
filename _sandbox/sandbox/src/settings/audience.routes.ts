import { settingsContract } from "@intentic/sandbox-contract/contracts/settings.contract";
import { audienceOfMode } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";

// THE WORDS THE EDITOR SPEAKS HERE: what the sandbox's mode speaks (sandbox-mode.ts audienceOfMode), plain while it runs
// hands-off and git's own while hands-on, the same for everyone on it. Until 2026-12-20 a person could choose their own
// words per sandbox (member-audience.ts); those choices are no longer read, and a new one is no longer kept.
export const createAudienceRoutes = (services: Pick<Services, "sandboxSettings">) => {
    const i = implement(settingsContract).$context<OrpcContext>();
    const spoken = async () => {
        const { mode } = await services.sandboxSettings.get();
        return { audience: audienceOfMode(mode), mode };
    };
    return {
        audience: i.audience.handler(spoken),
        // What an editor from before the change sends when a person picks their words: nothing is kept, and the answer is
        // the words the sandbox speaks, which that editor then wears.
        setAudience: i.setAudience.handler(async () => ({ audience: (await spoken()).audience, adopted: false })),
    };
};
