import { ZoneSchema } from "@intentic/sandbox-contract/time/zone";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { createSettingsRoutes } from "./settings.routes.js";
import { toolActor } from "../auth/actor.js";

// `adoptTimezone` is the one settings write that must refuse to overwrite. Every browser that opens a workspace calls
// it, so "last one wins" would mean a colleague in Tokyo silently moving an owner's nightly chores eight hours.

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/settings/timezone", actor: toolActor("loopback") };

test("the first browser's clock is taken, and no later one moves it or any other setting", async () => {
    const sandboxSettings = memorySettingsStore({ chatPages: false, systemPrompt: "Be brief." });
    const routes = createSettingsRoutes(
        unstubbed<Services>("services", { sandboxSettings, logger: unstubbed<Services["logger"]>("logger", { info: () => {} }) }),
    );
    const adopt = (zone: string) => call(routes.adoptTimezone, { timezone: ZoneSchema.parse(zone) }, { context });

    await expect(adopt("Europe/Warsaw")).resolves.toEqual({ timezone: "Europe/Warsaw", adopted: true });
    await expect(adopt("Asia/Tokyo")).resolves.toEqual({ timezone: "Europe/Warsaw", adopted: false });
    expect(await sandboxSettings.get()).toMatchObject({ timezone: "Europe/Warsaw", chatPages: false, systemPrompt: "Be brief." });
});
