import { LEGAL_CONTACT_EMAIL } from "@intentic/constants";
import { isStaleChunkError, recoverStaleChunk } from "@intentic/ui/chunk";
import { buildId } from "../../app/buildEpoch";
import { describeError, reportFault } from "../../app/clientDiagnostics";
import { reportStartupError } from "../../app/selfHeal";

// An error Vue caught: what is done about every one, and which of them leave a view undrawn (ViewBoundary.vue).

// What Vue was doing when a view stopped being drawn: its words in a dev build, and the number they shorten to in a
// production one (`https://vuejs.org/error-reference/#runtime-1`). A handler or a lifecycle hook that threw is not
// among them: what it was called from still stands.
const DRAWING: ReadonlySet<string> = new Set([`setup function`, `render function`, `component update`, `0`, `1`, `15`]);

/** Whether an error Vue describes as `info` stopped it drawing the component it came from. */
export const stoppedDrawing = (info: string): boolean => DRAWING.has(info.replace(/^.*#runtime-/u, ``));

/** Said, reported, and given to the two repairs a reload makes. True when this page is on its way to being reloaded. */
export const vueFault = (error: unknown, info: string): boolean => {
    console.error(`[vue] ${info}:`, error);
    // Durable record for whoever actually hit it, not just whoever's watching; `info` carries the diagnosis.
    reportFault(`vue.${info.replace(/\s+/g, `-`)}`, error);
    // A render that threw because this tab now runs two builds at once (a view loaded after the dev server re-bundled
    // its dependencies, against the new bundle) left that view blank, and nothing in the view can repair it: the one
    // reload onto this page that a dead chunk gets (loadChunk) is the fix here too.
    // Once per page, as there: a second one on the same page is left to the paths below.
    if (isStaleChunkError(error) && recoverStaleChunk()) {
        return true;
    }
    reportStartupError(error);
    return false;
};

// Windows hands a mail program an address of about two thousand characters and drops a longer one whole.
const MAIL_MOST = 1_900;

/** A mail to Intentic about a view that crashed, for its reader to look over and send. It names no sandbox and no file. */
export const crashMail = (error: unknown, component: string | undefined): string => {
    const { message, fields } = describeError(error);
    const start = `mailto:${LEGAL_CONTACT_EMAIL}?subject=${encodeURIComponent(`A view crashed: ${message.slice(0, 80)}`)}&body=`;
    const about = [`Build: ${buildId()}`, ...(component === undefined ? [] : [`In: ${component}`]), ``];
    const lines = [...about, ...(fields[`stack`] ?? message).split(`\n`)];
    let body = ``;
    for (const line of lines) {
        const longer = `${body}${encodeURIComponent(`${line}\n`)}`;
        if (start.length + longer.length > MAIL_MOST) {
            break;
        }
        body = longer;
    }
    return `${start}${body}`;
};
