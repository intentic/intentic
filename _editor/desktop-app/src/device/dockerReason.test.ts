import { dockerReasonOf } from "./dockerReason";

// Rust words an io::Error in the OS's language and always appends its number: the number is what is read, and the same
// number means something else on the other side (5 is EIO on Unix, 13 is ERROR_INVALID_DATA on Windows).
it.each<[string, boolean, ReturnType<typeof dockerReasonOf>]>([
    [`the docker command would not run: program not found (os error 2)`, true, { reason: `cliMissing`, osError: 2 }],
    [`C:\\Docker Desktop.exe would not start: The requested operation requires elevation. (os error 740)`, true, { reason: `launchFailed`, osError: 740 }],
    [`C:\\Docker Desktop.exe would not start: Odmowa dostępu. (os error 5)`, true, { reason: `denied`, osError: 5 }],
    [`Docker Desktop would not start: Błąd wejścia/wyjścia (os error 5)`, false, { reason: `launchFailed`, osError: 5 }],
    [`Docker Desktop would not start: Brak dostępu (os error 13)`, false, { reason: `denied`, osError: 13 }],
    [`Docker Desktop.exe would not start: Dane są nieprawidłowe. (os error 13)`, true, { reason: `launchFailed`, osError: 13 }],
    [`Docker Desktop.exe would not start: Access is denied.`, true, { reason: `denied` }],
    [`permission denied while trying to connect to the docker API at npipe:////./pipe/docker_engine`, true, { reason: `denied` }],
    [`something else entirely`, true, { reason: `other` }],
    [``, true, { reason: `none` }],
])(`reads why Docker did not start: %s`, (detail, windows, reason) => {
    expect(dockerReasonOf({ detail }, windows)).toEqual(reason);
});
