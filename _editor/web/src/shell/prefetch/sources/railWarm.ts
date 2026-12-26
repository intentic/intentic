import type { WarmTask } from "../warmPlan";
import { railPageReads } from "./sectionReads";

// Wish list behind each rail icon that leads to a page of the shell's own; extension data belongs to the view itself
// (ViewRegistration.warm, see extensionsWarm). The lists, and how long each answer is kept, are sectionReads.ts's.

export const railWarmSource = (): readonly WarmTask[] => railPageReads();
