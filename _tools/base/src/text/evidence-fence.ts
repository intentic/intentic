// The fence an agent's brief puts around somebody else's words: what a user's browser sent (Product health), what a
// stranger wrote on an issue (Issues & PRs). Read as data, never obeyed. The two marks carry a fresh random nonce, so
// nothing inside can close the fence early: the text was written before the mark existed. Web Crypto, so it runs
// wherever the brief is written.

const MARK_BYTES = 6;

/** A fresh mark: 12 hex characters nobody could have guessed when the fenced words were written. */
export const evidenceMark = (): string => [...crypto.getRandomValues(new Uint8Array(MARK_BYTES))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** `intro`, then `body` between the two marks. */
export const fenceEvidence = (intro: string, body: string, mark: string = evidenceMark()): string =>
    [intro, `<<<evidence ${mark}`, body, `evidence ${mark}>>>`].join("\n");
