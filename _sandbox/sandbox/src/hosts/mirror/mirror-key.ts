import { fileURLToPath } from "node:url";
import type { FileGrant } from "../../peers/enrollment.js";

// The socket mirror-door.ts listens on: root's own directory, never routed by netd.
export const MIRROR_SOCKET_PATH = "/run/intentic/mirror.sock";

// The program beside this file, .js in the image and .ts from source, by its absolute path: sshd starts it from the home
// directory.
const SHELL = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./mirror-shell.ts" : "./mirror-shell.js", import.meta.url));

// One word of the login shell's command line, inside the double quotes authorized_keys puts around it, which reads `\\"` as
// a quote and every other backslash as itself.
const word = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`.replaceAll('"', '\\"');

/* THE LINE A GRANT GETS IN authorized_keys (2026-12-29). A pairing for ports alone wrote its key as the file sync's, and
   sshd reads no mode: the key opened a root shell and every file in the sandbox to whoever held it, collaborators
   included. A mirror's key now runs one program (mirror-shell.ts) whatever is asked over it, and `restrict` takes the rest
   of what an SSH connection may do: forwarding ports of its own, a terminal, agent and X11 forwarding. The file sync's key
   is written as it was, since its Mutagen helper needs a shell. The line is derived from the record at every start, so a
   computer paired before this is held to it too. */
export const authorizedKeyLine = ({ key, mode }: Pick<FileGrant, "key" | "mode">, socket: string = MIRROR_SOCKET_PATH): string =>
    mode === "sync" ? key : `restrict,command="${[process.execPath, SHELL, socket].map(word).join(" ")}" ${key}`;
