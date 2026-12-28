// WHOSE A SANDBOX'S ADDRESS IS: the name and logo the signed-in account knows it by. The app says how, once at boot, and
// what draws it asks inside its render, so a list that lands later, a rename and a new logo all show by themselves.
// Undefined is "not one this reader knows": another person's, one since deleted, or a list that has not answered yet.
export interface SandboxFace {
    readonly name: string;
    /** Null while its owner has given it no logo. */
    readonly image: string | null;
}

let faceAt = (_url: string): SandboxFace | undefined => undefined;

export const provideSandboxFaces = (find: (url: string) => SandboxFace | undefined): void => {
    faceAt = find;
};

export const sandboxFaceOf = (url: string | undefined): SandboxFace | undefined => (url === undefined ? undefined : faceAt(url));
