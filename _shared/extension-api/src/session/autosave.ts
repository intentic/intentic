// A CHANGE THAT SAVES ITSELF, KEPT BY THE HOST RATHER THAN BY THE VIEW IT WAS MADE IN (`api.autosave`, 2.76.0). A form
// that saves as it goes waits a moment before it writes, so a run of edits is one write. Held in the view's own timer,
// that moment was lost when the view closed (a change made just before leaving never saved, while it still looked saved),
// or sent on the way out with its refusal landing in a view nobody would draw again.
//
// The host holds the waiting write instead, under a key of the extension's own (its namespace keeps it apart from every
// other extension's and the editor's). Each key waits out its own delay, a newer value replacing the one waiting; a key
// whose write is on its way holds the next one until that write lands, then sends only the newest, so two writes for one
// thing never race. Leaving the page sends whatever still waits. What a key's last write came to is kept per sandbox, so
// a view opened again reads a refusal it was not there to hear, and the next change to that key is its retry. A sandbox
// switch drops what waits for the sandbox being left rather than send it to the next one.
//
// A write is the record whole: one that stands on a copy taken when the view opened moves its draft onto the stored
// record first (`rebasedDraft`), so it does not take back a change another window made meanwhile.

// Where a key's write stands. No record is the quiet case: nothing waits, nothing is on its way, the last one landed.
export type AutosaveRecord =
    // Waiting out its delay, or behind the write ahead of it.
    | { readonly state: "waiting" }
    | { readonly state: "saving" }
    // The last write was refused, with the Error that refused it; kept until the key's next change.
    | { readonly state: "failed"; readonly error: Error };

export interface AutosaveApi {
    // Saves `value` under `key` through `write` once `delayMs` pass with no newer value for the key. The write's own
    // outcome is the record (`of`): it throws to be refused. What it answers is not kept.
    save<T, Answer>(key: string, value: T, write: (value: T) => Promise<Answer>, delayMs: number): void;
    // Sends what waits under `key`, or under every key of this extension, now; resolves once it, and anything queued
    // behind it, has landed. For a Save press or a dialog's close, where waiting out the delay would read as lost.
    flush(key?: string): Promise<void>;
    // Drops what waits under `key` unsent, with its record: what it would write is going away. One on its way still lands.
    forget(key: string): void;
    // Where the write under `key` stands, reactive inside a computed; undefined once the last one landed.
    of(key: string): AutosaveRecord | undefined;
}
