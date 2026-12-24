import { join } from "node:path";
import type { HeadroomDeps } from "./headroom.js";
import { fileReadingsLog, readingsLogDocument } from "./pace/readings-log.js";
import { createSpendPace } from "./pace/spend-pace.js";
import { fileUsageParkStore, usageParksDocument } from "./usage-parks.js";

/** What the headroom service keeps under <historyRoot>: the reads a provider holds off, and the readings a pace is measured from. */
export const headroomFiles = (historyRoot: string): Pick<HeadroomDeps, "parks" | "pace"> => ({
    parks: fileUsageParkStore(join(historyRoot, usageParksDocument.path)),
    pace: createSpendPace(fileReadingsLog(join(historyRoot, readingsLogDocument.path))),
});
