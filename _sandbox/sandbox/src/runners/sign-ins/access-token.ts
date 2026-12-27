import { createHash } from "node:crypto";
import { z } from "zod";

// An access token as a parent hands it to a runner for a vendor's program there (program-access.ts), read out of the
// program's home at the parent (runtimes/vendor-cli/vendor-cli-access.ts).

// Seconds left rather than a time, since the two machines' clocks need not agree.
export const LentAccessSchema = z.object({ token: z.string().min(1), expiresInSeconds: z.number(), issuer: z.string().optional() });
export type LentAccess = z.infer<typeof LentAccessSchema>;

// Names a token without being one, so which token was refused can be said between machines and compared.
export const tokenMark = (token: string): string => createHash("sha256").update(token).digest("hex");
