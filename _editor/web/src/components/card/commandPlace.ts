/**
 * The environment a device call names (run_command's `in`), the way the computer reads it (machine
 * environments/crossing.ts `targetOf`): WSL's default distro, a distro by name, or the Windows side from inside a
 * distro. Any other word is the computer's to refuse, and the card shows it as the call gave it. Pure.
 */
export type CommandEnvironment =
    | { readonly kind: `wsl`; readonly distro: string | undefined }
    | { readonly kind: `windows` }
    | { readonly kind: `named`; readonly name: string };

export const commandEnvironment = (named: string): CommandEnvironment => {
    if (named === `windows`) {
        return { kind: `windows` };
    }
    if (named === `wsl`) {
        return { kind: `wsl`, distro: undefined };
    }
    return named.startsWith(`wsl:`) && named.length > `wsl:`.length ? { kind: `wsl`, distro: named.slice(`wsl:`.length) } : { kind: `named`, name: named };
};
