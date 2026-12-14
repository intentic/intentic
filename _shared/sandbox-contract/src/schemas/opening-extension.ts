import { z } from "zod";

// (2026-12-14) The workspace extension whose backend opened the conversation with its own token, and the job it named:
// what the board stacks an extension's runs by (models/agent-stack.ts). Set daemon-side at the agent door from the token
// the request carried, never from its body.
export const OpeningExtensionSchema = z.object({
    id: z.string().min(1).describe("The extension, as publisher.name."),
    job: z.string().min(1).optional().describe("The job the opening turn ran for (`job`, else `runRole`), when it named one."),
});
export type OpeningExtension = z.infer<typeof OpeningExtensionSchema>;
