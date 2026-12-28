import type { RunnerCaller } from "@intentic/sandbox-contract/protocol/doors/runner-approvals";
import type { Caller } from "../auth/auth.js";
import { opt } from "../opt.js";

// Zod's arrays are mutable and its optional fields admit explicit undefined; Caller deliberately uses readonly arrays and
// exact optional properties. Keep that representation difference at the wire boundary, with no assertion about identity.

const editsOnWire = (edits: Caller["edits"] | RunnerCaller["edits"]): "none" | "all" | string[] | undefined => {
    if (edits === undefined || edits === "none" || edits === "all") {
        return edits;
    }
    return [...edits];
};

export const callerToRunner = (caller: Caller | undefined): RunnerCaller | undefined =>
    caller === undefined
        ? undefined
        : {
              email: caller.email,
              tier: caller.tier,
              ...opt("name", caller.name),
              ...opt("picture", caller.picture),
              ...opt("agents", caller.agents),
              ...opt("edits", editsOnWire(caller.edits)),
              ...opt("lands", caller.lands),
              ...opt("areas", caller.areas === undefined ? undefined : [...caller.areas]),
              ...opt("assistants", caller.assistants === undefined ? undefined : [...caller.assistants]),
              ...opt("manages", caller.manages === undefined ? undefined : [...caller.manages]),
          };

export const callerFromRunner = (caller: RunnerCaller | undefined): Caller | undefined =>
    caller === undefined
        ? undefined
        : {
              email: caller.email,
              tier: caller.tier,
              ...opt("name", caller.name),
              ...opt("picture", caller.picture),
              ...opt("agents", caller.agents),
              ...opt("edits", editsOnWire(caller.edits)),
              ...opt("lands", caller.lands),
              ...opt("areas", caller.areas === undefined ? undefined : [...caller.areas]),
              ...opt("assistants", caller.assistants === undefined ? undefined : [...caller.assistants]),
              ...opt("manages", caller.manages === undefined ? undefined : [...caller.manages]),
          };
