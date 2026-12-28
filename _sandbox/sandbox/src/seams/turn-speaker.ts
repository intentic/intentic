import { speakerActor, speakerOwner, type TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { Actor } from "../auth/actor.js";
import { opt } from "../opt.js";
import type { TurnInput } from "./turn-starter.js";

// Who is speaking, built once at a door from what the middleware verified on the request, never from the body: a
// signed-in member is a person, an API key's holder a program. The one-line facts older readers take (the turn's
// `actor`, the conversation's `owner`) are derived from it here, so they can never disagree with it.

/** The verified speaker behind a request; undefined for a caller the sandbox cannot name (a per-boot secret). */
export const speakerOf = (actor: Actor): TurnSpeaker | undefined => {
    switch (actor.kind) {
        case "person":
            return { kind: "person", email: actor.reach.email, ...opt("name", actor.reach.name) };
        case "key":
            return { kind: "program", token: actor.label };
        default:
            return undefined;
    }
};

/** A turn's attribution from its speaker: the speaker itself, and the actor and owner derived from it. */
export const spokenBy = (speaker: TurnSpeaker | undefined): Pick<TurnInput, "speaker" | "actor" | "owner"> => {
    if (speaker === undefined) {
        return {};
    }
    return { speaker, ...opt("actor", speakerActor(speaker)), ...opt("owner", speakerOwner(speaker)) };
};
