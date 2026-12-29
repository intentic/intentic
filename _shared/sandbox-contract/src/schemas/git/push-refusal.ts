import { z } from "zod";

// Who sent a push, who refused it, why its hooks did not run, and what kept it from getting past the refusal by itself:
// the words a run (PushRunSchema in git.ts) says them in.

// Who said no to a push, read off git's own words (`pushRefusal`); the three answers ask three different things of the
// owner.
// hook: this repo's own pre-push hook refused it; what it printed is about the code, and the terminal holds all of it.
// remote: the server rejected the refs (non-fast-forward, protected branch); pull first or push elsewhere.
// transport: it never got there (credentials, unreachable host); a retry is the only useful button.
export const PushRefusalSchema = z.enum(["hook", "remote", "transport"]);
export type PushRefusal = z.infer<typeof PushRefusalSchema>;

// What sent a push: a person's Push in a review, who is asked about a refusal, or backing up (the back-up rule by itself,
// or a Back up now), whose own status reports a refusal and tries again where it can.
export const PushSentBySchema = z.enum(["push", "backup"]);
export type PushSentBy = z.infer<typeof PushSentBySchema>;

// Why a push ran none of the repository's own hooks. A hook kept in the tree is a program whoever edits the tree writes,
// and the push runs outside the environment a restricted conversation is held in, so none runs while there may be one.
// private: conversations here can be private, which holds every one of them.
// invitee: someone here is below Full access, which holds the conversations acting for them.
export const HooksSkippedSchema = z.enum(["private", "invitee"]);
export type HooksSkipped = z.infer<typeof HooksSkippedSchema>;

// What kept a push from bringing in the commits its remote had gained, so it could not go again by itself: two things only
// a person or an agent can settle, and asking the same again meets either once more.
// clash: both sides changed the same lines.
// uncommitted: they change files that hold uncommitted work, which bringing them in would overwrite.
export const PushStopSchema = z
    .object({
        kind: z.enum(["clash", "uncommitted"]).describe("`clash`: both sides changed the same lines. `uncommitted`: they change files that hold uncommitted work."),
        paths: z.array(z.string()).describe("The files it is about, relative to the repository root."),
    })
    .describe("Why a push the remote refused for having newer commits could not bring them in and go again. Nothing was changed. Absent for every other ending.");
export type PushStop = z.infer<typeof PushStopSchema>;
