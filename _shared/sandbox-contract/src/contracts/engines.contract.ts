import { procedure } from "../protocol/route-meta.js";
import {
    EngineChannelInputSchema,
    EngineRevertInputSchema,
    EnginesViewSchema,
    EngineUpdateAllResultSchema,
    EngineUpdateInputSchema,
    EngineWriteResultSchema,
} from "../schemas/engines.js";

// The agent engines this sandbox runs, which version of each, and where it comes from. Every write answers the whole
// view after it, and is Full access's alone, checked again in the handler: it installs code every turn then runs.
export const enginesContract = {
    view: procedure
        .route({
            method: "GET",
            path: "/engines",
            summary: "Which version of each engine runs here, and what is on offer",
            description:
                "Every agent engine this sandbox can run (Claude Code, Codex, Cursor and the rest): the version a turn started now would use, whether that is the image's copy or one installed over it, the version waiting if there is one, and the version kept back to return to.",
        })
        .output(EnginesViewSchema),
    setChannel: procedure
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/engines/channel",
            summary: "Choose where an engine's version comes from",
            description:
                "Sets the standing answer for one engine: the version this project has tested, upstream's newest, one pinned version, or the copy the image carries.",
        })
        .input(EngineChannelInputSchema)
        .output(EngineWriteResultSchema),
    update: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/engines/update",
            summary: "Install a version of one engine now",
            description:
                "Installs and switches to the version its channel offers, or one you name, which is how to take a version nobody has tested yet. When there is nothing to install it answers with nothing applied. A version that would not download or launch is refused with the reason, and the engine stays as it was.",
        })
        .input(EngineUpdateInputSchema)
        .output(EngineWriteResultSchema),
    updateAll: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/engines/update-all",
            summary: "Update every engine that has a version waiting",
            description:
                "Installs them one after another and answers when the last is done, naming the ones it could not update and why. The updates go on to their end if you hang up.",
        })
        .output(EngineUpdateAllResultSchema),
    revert: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/engines/revert",
            summary: "Go back to the version an engine ran before",
            description: "Switches one engine to the version kept from before its last change.",
        })
        .input(EngineRevertInputSchema)
        .output(EngineWriteResultSchema),
};
