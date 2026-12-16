// WHAT CLOSING THE ADD SANDBOX DIALOG LEAVES GOING (AddSandboxDialog.vue, models/sandbox/addSandbox.ts). Its run is kept
// with the dialog put away while the run still goes by itself: a press in the air, a machine setting up, the app's
// install, a command already run on a server. One that needs nothing more from the reader, or can go no further, goes
// with the dialog: nothing started (a form, or a refusal), a run that failed, a command nobody ran (its row stays a
// setup to finish, as before), and one already open.

/** Where the dialog's run stands as it is closed. */
export interface AddRunAtClose {
    /** A press is in the air (making the row, paying, minting its code). */
    readonly busy: boolean;
    /** Where the press went; undefined while nothing started. */
    readonly started: `here` | `machine` | `hosted` | `command` | `attach` | undefined;
    /** The row reported in and was selected: what is left is the workspace itself. */
    readonly opened: boolean;
    /** The command's code was redeemed on a server. */
    readonly claimed: boolean;
    /** The run stopped: a machine's run failed, a machine of ours could not start, the app's install failed or stopped. */
    readonly failed: boolean;
}

/** Whether the run is kept going once its dialog is closed. Pure. */
export const keptOnClose = (run: AddRunAtClose): boolean => {
    if (run.busy) {
        return true;
    }
    if (run.started === undefined || run.opened || run.failed) {
        return false;
    }
    return run.started !== `command` || run.claimed;
};
