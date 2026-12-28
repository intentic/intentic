// How a stored secret is written wherever words go to an agent: `{{secret:NAME}}`, filled in where a command or a call runs
// and read as itself everywhere else. One spelling for whoever writes one: a person's answer that is a secret, on the web,
// a phone or the sandbox itself.

const REFERENCE = /\{\{secret:[^{}]+\}\}/u;

/** The reference that stands for a stored secret in the words of an answer. */
export const secretReference = (name: string): string => `{{secret:${name}}}`;

/** Whether words already carry a reference, so what they answer with is stored. */
export const carriesSecretReference = (words: string): boolean => REFERENCE.test(words);
