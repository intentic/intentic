import type { WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import type { VisitorFile, VisitorMessage } from "./wire.js";

/* WHAT THE BACKEND TELLS THE WIDGET, over the public door. Types alone: the widget's bundles must not carry zod. */

/** The contract's settings, and which build of the panel to fetch, which is what lets a browser keep it for good. */
export type WidgetConfig = WebchatPublicConfig & { readonly panel?: string | undefined };

/** A message as its visitor may see it: whoever of the owner's people wrote it stays unnamed. */
export type WidgetMessage = Omit<VisitorMessage, `by` | `rev`>;

export interface WidgetPending extends Omit<WebchatPending, `replies`> {
    readonly replies: readonly WidgetMessage[];
    /** The thread's change count, sent back as `rev` next time. */
    readonly rev?: number | undefined;
    /** The last message somebody here has read, or the agent was told. */
    readonly read?: number | undefined;
    /** One of the owner's people is writing. */
    readonly typing?: true | undefined;
}

/** Why a call was refused, where the widget has words of its own for it; the sentence beside it is for anything else. */
export type RefusalCode = `busy` | `full` | `large` | `limit` | `origin` | `other-browser` | `signin` | `slow` | `today` | `bots` | `resume` | `gone`;

export interface Refusal {
    readonly error: string;
    readonly code?: RefusalCode | undefined;
    /** Seconds until the same call is worth making again; none means it is not. */
    readonly retryAfter?: number | undefined;
    /** For a part that came out of turn: how much of the file is here. */
    readonly offset?: number | undefined;
}

export interface UploadBegun {
    readonly id: string;
}
export interface PartTaken {
    readonly offset: number;
}

/** A notice's code, for a widget that `speaks` 2 (wake.ts has the sentence of each). */
export type NoticeCode = `approval` | `either` | `failed` | `person`;

export type { VisitorFile };
