import { z } from "zod";

// What the tools of a contact's server answer with. A type, not an interface: the SDK's result type wants the implicit
// index signature only an alias carries.
export type ToolAnswer = { content: { type: "text"; text: string }[] };

/** A tool's whole answer as one JSON text block, so the model can branch on `ok` without parsing prose. */
export const answer = <Payload extends object>(payload: Payload): ToolAnswer => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

const CallExtraSchema = z.object({ signal: z.instanceof(AbortSignal) });

/** The signal a tool call ends by, off what the SDK hands beside its input. */
export const signalOf = (extra: unknown): AbortSignal | undefined => CallExtraSchema.safeParse(extra).data?.signal;
