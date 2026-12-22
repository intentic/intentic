import { z } from "zod";

// What a need asks for (needs.ts), one word per kind; each kind's subject and ask live in needs.ts, the deploy need's in
// stack-grants.ts, and the queued and asked needs' in queued-need.ts. Its own module so the list can grow without pushing needs.ts
// past its size.

const FIRST_KINDS = ["capability", "secret", "grant", "release", "environment", "automation", "instruction", "host-power"] as const;
export const NEED_KINDS = [...FIRST_KINDS, "claim", "route", "redirect", "deploy", "wsl-memory", "contact", "contact-pair", "phone-rules", "queued", "asked"] as const;
export const NeedKindSchema = z
    .enum(NEED_KINDS)
    .describe(
        "What is being asked for: a connection, a secret's value, wider reach, a gated credential, a tool in the image, an automation to run unattended, a standing rule written into an AGENTS.md, power settings changed on the computer this sandbox runs on, a project claimed for this sandbox so the owner's other sandboxes report its problems here, a person's leave for this sandbox to act as them in another, a person's message sent on to the sandbox it was meant for, a managed stack let receive the secrets its manifest reads, a smaller WSL VM for the PC this sandbox runs on, another sandbox added or accepted as a contact, one of the owner's own sandboxes made one, a change to what a paired phone is held to, the owner's yes to a call their guardrails queued, or a person's to one a gate asks about on a card of its own.",
    );
export type NeedKind = z.infer<typeof NeedKindSchema>;

// Every need's id opens on this, which no parked card's does: how a card's `requestId` says that a need stands behind it.
export const NEED_ID_PREFIX = "need-";
export const isNeedId = (id: string): boolean => id.startsWith(NEED_ID_PREFIX);
