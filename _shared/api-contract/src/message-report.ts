import { z } from "zod";

// A MESSAGE OF AN AGENT'S THAT ITS READER REPORTS to the people who run the platform, from the Android app's message menu
// (2026-12-23): Google Play asks for one of every app that shows what an AI wrote. `text` is the message as the reader
// saw it, which only their own press sends here.
export const MESSAGE_REPORT_TEXT_MAX = 8000;
export const MessageReportReasonSchema = z.enum(["offensive", "sexual", "dangerous", "other"]);
export const MessageReportSchema = z.object({
    reason: MessageReportReasonSchema,
    text: z.string().trim().min(1).max(MESSAGE_REPORT_TEXT_MAX),
});
export type MessageReport = z.infer<typeof MessageReportSchema>;
