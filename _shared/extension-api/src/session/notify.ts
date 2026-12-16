// THE APP'S RECEIPTS (`api.notify`, 2.76.0): one line that something happened and is over, in the corner of whatever the
// reader is looking at, retiring itself. For an outcome a view cannot say because it is no longer open: work that ended
// after its view closed reaches the reader here. A run filed through `api.operations` raises its own receipt when it ends
// unwatched; this is for an outcome that is not such a run.

export interface Receipt {
    // done: it worked. problem: it did not. info: nothing to do. warning: nothing broke yet. Absent is done.
    readonly tone?: "done" | "problem" | "info" | "warning" | undefined;
    // The app's own words, in the past tense: "Runner omen added". A caught message goes in `detail`, never here.
    readonly title: string;
    // The second line: the cause, or what happens next.
    readonly detail?: string | undefined;
    // At most one press, back to where the outcome can be read ("Show"); a receipt asks for no answer.
    readonly action?: { readonly label: string; readonly run: () => void | Promise<void> } | undefined;
}

export interface NotifyApi {
    // Says it now, in place of the receipt showing: the answer to a press the reader just made.
    report(receipt: Receipt): void;
    // Says it once the receipt showing has gone, so two outcomes that end in one moment are both read: for an outcome the
    // reader was not there to see end.
    queue(receipt: Receipt): void;
}
