import { z } from "zod";

// How a webhook's sender signs what it sends, by the provider's own scheme: github (X-Hub-Signature-256), linear
// (Linear-Signature), sentry (Sentry-Hook-Signature), stripe (Stripe-Signature) and standard-webhooks
// (webhook-id/webhook-timestamp/webhook-signature, what Svix, Clerk, Resend and others send).
export const WEBHOOK_SIGNATURE_SCHEMES = ["github", "linear", "sentry", "stripe", "standard-webhooks"] as const;
export const WebhookSignatureSchemeSchema = z.enum(WEBHOOK_SIGNATURE_SCHEMES);
export type WebhookSignatureScheme = z.infer<typeof WebhookSignatureSchemeSchema>;
export const WebhookSignatureSchema = z.object({
    scheme: WebhookSignatureSchemeSchema.describe("Which provider's signing scheme the sender uses."),
    secret: z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
        .describe("The name of the sandbox secret holding the signing secret the provider showed, like GITHUB_WEBHOOK_SECRET. The value itself is never stored here."),
});
export type WebhookSignature = z.infer<typeof WebhookSignatureSchema>;

// Where in a webhook's JSON body whoever caused the call is named, dots between the keys.
export const WebhookSenderPathSchema = z
    .string()
    .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,5}$/u)
    .max(200);
