// What every check here answers: the value it established, or why not in a sentence a person can read.
export type Verdict<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

export const pass = <T>(value: T): Verdict<T> => ({ ok: true, value });
export const fail = <T>(reason: string): Verdict<T> => ({ ok: false, reason });
