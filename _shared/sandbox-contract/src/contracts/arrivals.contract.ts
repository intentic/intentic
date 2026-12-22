import { procedure } from "../protocol/route-meta.js";
import {
    ArrivalAbandonedSchema,
    ArrivalApplySchema,
    ArrivalHostsSchema,
    ArrivalPlanSchema,
    ArrivalReportSchema,
    ArrivalScanSchema,
    ProviderKeysAppliedSchema,
    ProviderKeysApplySchema,
    ProviderKeysSchema,
} from "../state/arrival.js";

// Sandboxes moving in: a plan read off a connected device, applied by its token, and the model keys the owner's devices
// hold. A plan read off an archive takes the archive's bytes and stays a raw route (`POST /arrivals/plan`).
// The two for model API keys on the owner's devices each read credential files off the owner's computers, so never a panel
// process's.
export const arrivalsContract = {
    hosts: procedure
        .route({
            method: "GET",
            path: "/arrivals/hosts",
            summary: "Computers an assistant could be moved in from",
            description: "The owner's connected computers, each asked whether it holds an assistant this sandbox can take over. One that could not be asked says why.",
        })
        .output(ArrivalHostsSchema),
    scan: procedure
        .route({
            method: "POST",
            path: "/arrivals/scan",
            summary: "Read what a computer's assistant would bring",
            description:
                "Packs the assistant found on the named computer and answers the plan: every item it would add, change or skip. Nothing is applied; send the plan's token to `POST /arrivals/apply`.",
        })
        .input(ArrivalScanSchema)
        .output(ArrivalPlanSchema),
    apply: procedure
        .route({
            method: "POST",
            path: "/arrivals/apply",
            summary: "Move in what a plan listed",
            description:
                "Applies the items you name from the plan its token stands for, and reports what became of each. A plan replaced or abandoned since is refused, to be read again.",
        })
        .input(ArrivalApplySchema)
        .output(ArrivalReportSchema),
    keys: procedure
        .route({
            method: "GET",
            path: "/arrivals/keys",
            summary: "Model API keys found on your computers",
            description: "The model providers' keys other tools keep on the owner's connected computers, each shown by its last four characters. A computer that is asleep or holds none is not in the list.",
        })
        .meta({ panel: false })
        .output(ProviderKeysSchema),
    applyKeys: procedure
        .route({
            method: "POST",
            path: "/arrivals/keys/apply",
            summary: "Connect model API keys found on your computers",
            description: "Reads the keys you picked off the computers holding them and makes each a model provider of this sandbox.",
        })
        .meta({ panel: false })
        .input(ProviderKeysApplySchema)
        .output(ProviderKeysAppliedSchema),
    abandon: procedure
        .route({
            method: "DELETE",
            path: "/arrivals",
            summary: "Drop the plan being looked at",
            description: "Forgets the plan and deletes what was unpacked for it. Answers whether there was one.",
        })
        .output(ArrivalAbandonedSchema),
};
