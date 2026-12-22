import type { GroupSamples } from "./context.ts";

export const definitionSamples: GroupSamples<`definition`> = () => ({ view: undefined, workspace: undefined, publishWorkspace: { remote: `https://github.com/acme/smoke.git` } });
