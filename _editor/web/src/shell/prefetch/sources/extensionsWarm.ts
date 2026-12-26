import type { WarmTask } from "../warmPlan";
import { everyViewReads } from "./sectionReads";

// Collects every registered view's warm() wishes (ViewRegistration.warm to HostQuery) into the plan, so
// what's warmed is exactly what the view's own useQuery observes. Always the `rail` band: a contribution
// can't claim how close the user is.

export const extensionsWarmSource = (): readonly WarmTask[] => everyViewReads();
