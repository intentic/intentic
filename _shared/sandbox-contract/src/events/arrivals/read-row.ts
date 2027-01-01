import { asChildNews } from "../child-news.js";
import type { TranscriptRow } from "../transcript.js";
import { asJobNews } from "./job-news.js";
import { asSandboxWords } from "./sandbox-words.js";

/** A row as the record holds it, read as what it is where that is a prompt nobody here typed: another sandbox's message
 *  (sandbox-words.ts), how a background job is going (job-news.ts), or news about a subagent in an older record
 *  (child-news.ts). Every reader's rows go through here, so each draws them the same. Any other row comes back as the
 *  same object. */
export const readRow = (row: TranscriptRow): TranscriptRow => asSandboxWords(asJobNews(asChildNews(row)));
