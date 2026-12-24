//! Which program a person's terminal runs, and where. Windows: PowerShell 7 (`pwsh`) where it is installed, else Windows
//! PowerShell; `cmd` when asked for; `wsl.exe -d <distro>` for a `wsl:<distro>` environment. Linux: the user's login
//! shell, or another one `/etc/shells` lists when asked for by name. A container runs Docker directly in that environment.

use std::ffi::OsStr;
#[cfg(not(windows))]
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;

use crate::environments::Environment;

/// Why a terminal cannot be opened as asked: said to the daemon as a 400.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal(pub String);

/// A terminal's program, its working folder and its name in the list.
pub struct Launch {
    pub command: CommandBuilder,
    pub title: String,
}

/// The program a terminal opens with: `shell` is the daemon's ask (`pwsh`, `powershell`, `cmd` on Windows; a shell's
/// name or path from `/etc/shells` on Linux), `cwd` where it starts (the home folder when absent or not a folder).
pub async fn launch(
    environment: &Environment,
    shell: Option<&str>,
    cwd: Option<&str>,
    container: Option<&str>,
) -> Result<Launch, Refusal> {
    let mut launch = match (container, environment) {
        (Some(_), _) if shell.is_some() => {
            return Err(Refusal(
                "A container terminal chooses its own shell.".into(),
            ));
        }
        (Some(name), _) => {
            let launch = docker_shell(environment, name, on_path)?;
            if let Environment::Wsl(distro) = environment {
                require_wsl_docker(distro).await?;
            }
            launch
        }
        (None, Environment::Native) => native(shell, cwd)?,
        (None, Environment::Wsl(distro)) => wsl(distro, shell, cwd)?,
    };
    // A person's shell, not an agent's: the keyring's hint must not ride along from the agent that started remoted.
    launch.command.env_remove("INTENTIC_AGENT_COMMAND");
    #[cfg(windows)]
    in_full(&mut launch.command)?;
    Ok(launch)
}

// Windows is given the program's file and not its name: a name that is not found it would look for in the folder this
// process stands in, which may be a stranger's.
#[cfg(windows)]
fn in_full(command: &mut CommandBuilder) -> Result<(), Refusal> {
    let program = command.get_argv()[0].clone();
    if Path::new(&program).is_absolute() {
        return Ok(());
    }
    let found = first_in(command.get_env("PATH").unwrap_or_default(), &program);
    let Some(found) = found else {
        return Err(Refusal(format!(
            "{} was not found on this computer",
            program.to_string_lossy()
        )));
    };
    command.get_argv_mut()[0] = found.into_os_string();
    Ok(())
}

/// What a distro's shell is told it is called: the variable `consoles::busy_in` finds it by, since no list of Windows'
/// processes has what runs in a distro.
pub const NAMED: &str = "INTENTIC_TERMINAL";

fn is_wsl(program: &OsStr) -> bool {
    program
        .to_str()
        .and_then(|path| path.rsplit(['\\', '/']).next())
        .is_some_and(|name| name.eq_ignore_ascii_case("wsl.exe"))
}

/// Names the terminal to the distro's shell it opens. A shell of this system's own is found by its process, so it is told
/// nothing.
pub fn named(command: &mut CommandBuilder, terminal: &str) {
    if !command
        .get_argv()
        .first()
        .is_some_and(|program| is_wsl(program))
    {
        return;
    }
    // Only what WSLENV lists crosses into a distro; `/u` is this way and not back.
    let crossing = command
        .get_env("WSLENV")
        .and_then(|listed| listed.to_str())
        .filter(|listed| !listed.is_empty())
        .map(|listed| format!("{listed}:"))
        .unwrap_or_default();
    command.env("WSLENV", format!("{crossing}{NAMED}/u"));
    command.env(NAMED, terminal);
}

// Only the fixed script runs through a shell, inside the container. Its name is a single Docker argument,
// checked here too so an option can never stand in for it.
fn docker_shell(
    environment: &Environment,
    name: &str,
    find: impl FnOnce(&str) -> Option<PathBuf>,
) -> Result<Launch, Refusal> {
    if name.len() > 255
        || !name.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    {
        return Err(Refusal("Enter a valid Docker container name.".into()));
    }
    let mut command = match environment {
        Environment::Native => {
            let docker = find(if cfg!(windows) {
                "docker.exe"
            } else {
                "docker"
            })
            .ok_or_else(|| Refusal("Docker was not found on this computer.".into()))?;
            CommandBuilder::new(docker.as_os_str())
        }
        Environment::Wsl(distro) => {
            let mut command = CommandBuilder::new("wsl.exe");
            command.args(["-d", distro, "--", "docker"]);
            command
        }
    };
    command.args([
        "exec",
        "-it",
        "-e",
        "TERM=xterm-256color",
        "-e",
        "COLORTERM=truecolor",
        name,
        "sh",
        "-c",
        "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
    ]);
    Ok(Launch {
        command,
        title: name.to_owned(),
    })
}

// Windows' PATH says nothing about a distro's Docker CLI. Check there, within the daemon's five-second deadline.
#[cfg(windows)]
async fn require_wsl_docker(distro: &str) -> Result<(), Refusal> {
    use std::process::Stdio;
    use std::time::Duration;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let probe = tokio::process::Command::new("wsl.exe")
        .args(["-d", distro, "--", "docker", "--version"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true)
        .status();
    match tokio::time::timeout(Duration::from_secs(4), probe).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Err(_) => Err(Refusal(format!(
            "Docker did not answer in wsl:{distro} in time."
        ))),
        _ => Err(Refusal(format!("Docker was not found in wsl:{distro}."))),
    }
}

#[cfg(not(windows))]
async fn require_wsl_docker(_distro: &str) -> Result<(), Refusal> {
    Err(Refusal("WSL terminals open only on Windows".into()))
}

fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    home.map(PathBuf::from).filter(|path| path.is_dir())
}

// The folder asked for when it is one, else home.
fn start_in(cwd: Option<&str>) -> Option<PathBuf> {
    cwd.map(PathBuf::from)
        .filter(|path| path.is_dir())
        .or_else(home)
}

/// The first `name` on this process's PATH.
pub fn on_path(name: &str) -> Option<PathBuf> {
    first_in(&std::env::var_os("PATH")?, OsStr::new(name))
}

// A folder that is not said from the root on is left out: what it means changes with the folder a program is started in,
// and an empty one means that folder itself.
fn first_in(path: &OsStr, name: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(windows)]
fn native(shell: Option<&str>, cwd: Option<&str>) -> Result<Launch, Refusal> {
    let pwsh = || {
        on_path("pwsh.exe").or_else(|| {
            std::env::var_os("ProgramFiles")
                .map(|dir| {
                    Path::new(&dir)
                        .join("PowerShell")
                        .join("7")
                        .join("pwsh.exe")
                })
                .filter(|path| path.is_file())
        })
    };
    let (program, args, title): (PathBuf, &[&str], &str) = match shell {
        None => match pwsh() {
            Some(path) => (path, &["-NoLogo"], "pwsh"),
            None => (PathBuf::from("powershell.exe"), &["-NoLogo"], "powershell"),
        },
        Some("pwsh") => (
            pwsh().ok_or_else(|| {
                Refusal("PowerShell 7 (pwsh) is not installed on this computer".into())
            })?,
            &["-NoLogo"],
            "pwsh",
        ),
        Some("powershell") => (PathBuf::from("powershell.exe"), &["-NoLogo"], "powershell"),
        Some("cmd") => (PathBuf::from("cmd.exe"), &[], "cmd"),
        Some(other) => {
            return Err(Refusal(format!(
                "{other:?} is not a shell here: ask for pwsh, powershell or cmd"
            )));
        }
    };
    let mut command = CommandBuilder::new(program.as_os_str());
    command.args(args);
    if let Some(dir) = start_in(cwd) {
        command.cwd(dir.as_os_str());
    }
    Ok(Launch {
        command,
        title: title.to_owned(),
    })
}

#[cfg(windows)]
fn wsl(distro: &str, shell: Option<&str>, cwd: Option<&str>) -> Result<Launch, Refusal> {
    if let Some(shell) = shell {
        return Err(Refusal(format!(
            "a WSL terminal opens the distro's own login shell; {shell:?} cannot be chosen"
        )));
    }
    let mut command = CommandBuilder::new("wsl.exe");
    command.args(["-d", distro, "--cd"]);
    // A Linux path is the distro's; anything else starts in the distro user's home.
    match cwd {
        Some(dir) if dir.starts_with('/') => command.arg(dir),
        _ => command.arg("~"),
    }
    if let Some(dir) = home() {
        command.cwd(dir.as_os_str());
    }
    Ok(Launch {
        command,
        title: distro.to_owned(),
    })
}

#[cfg(not(windows))]
fn native(shell: Option<&str>, cwd: Option<&str>) -> Result<Launch, Refusal> {
    let mut command = match shell {
        // The user's login shell, run as one (argv0 `-bash`): $SHELL, else the password database.
        None => CommandBuilder::new_default_prog(),
        Some(asked) => {
            let path = listed_shell(asked, &read_etc_shells()).ok_or_else(|| {
                Refusal(format!(
                    "{asked:?} is not a shell /etc/shells lists on this computer"
                ))
            })?;
            let mut command = CommandBuilder::new(path.as_os_str());
            command.arg("-l");
            command
        }
    };
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    if let Some(dir) = start_in(cwd) {
        command.cwd(dir.as_os_str());
    }
    let title = match shell {
        Some(asked) => basename(asked),
        None => basename(&command.get_shell()),
    };
    Ok(Launch { command, title })
}

#[cfg(not(windows))]
fn wsl(_distro: &str, _shell: Option<&str>, _cwd: Option<&str>) -> Result<Launch, Refusal> {
    Err(Refusal("WSL terminals open only on Windows".into()))
}

#[cfg(not(windows))]
fn read_etc_shells() -> String {
    std::fs::read_to_string("/etc/shells").unwrap_or_default()
}

/// The `/etc/shells` entry `asked` names: the path itself, or an entry's file name.
pub fn listed_shell(asked: &str, etc_shells: &str) -> Option<PathBuf> {
    etc_shells
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with('/'))
        .find(|line| {
            *line == asked
                || Path::new(line).file_name().and_then(|name| name.to_str()) == Some(asked)
        })
        .map(PathBuf::from)
        .filter(|path| path.is_file())
}

#[cfg(not(windows))]
fn basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(OsString::from)
        .and_then(|name| name.into_string().ok())
        .unwrap_or_else(|| path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_distros_shell_is_told_its_name_beside_what_already_crosses() {
        let env = |command: &CommandBuilder, name: &str| {
            command
                .get_env(name)
                .map(|value| value.to_str().unwrap().to_owned())
        };
        let mut command = CommandBuilder::new("wsl.exe");
        command.env("WSLENV", "GOPATH/p");
        named(&mut command, "web-1");
        assert_eq!(env(&command, NAMED).as_deref(), Some("web-1"));
        assert_eq!(
            env(&command, "WSLENV").as_deref(),
            Some("GOPATH/p:INTENTIC_TERMINAL/u")
        );
        let mut in_full = CommandBuilder::new(r"C:\Windows\System32\wsl.exe");
        named(&mut in_full, "web-2");
        assert_eq!(env(&in_full, NAMED).as_deref(), Some("web-2"));
        let mut native = CommandBuilder::new("pwsh.exe");
        named(&mut native, "web-1");
        assert_eq!(env(&native, NAMED), None);
    }

    // The tests run in the crate's folder, so a relative PATH finds what lies there, as it would find a stranger's.
    #[test]
    fn a_program_is_looked_for_only_in_folders_said_from_the_root_on() {
        let here = std::env::current_dir().unwrap();
        let name = OsStr::new("Cargo.toml");
        let joined = |folders: &[&Path]| std::env::join_paths(folders).unwrap();
        for folder in ["", ".", "./", "../terminals"] {
            assert_eq!(first_in(&joined(&[Path::new(folder)]), name), None);
        }
        assert_eq!(
            first_in(&joined(&[Path::new("."), &here]), name),
            Some(here.join(name))
        );
    }

    #[test]
    fn a_container_name_is_one_argument_to_docker_in_the_chosen_environment() {
        let native = if cfg!(windows) {
            "docker.exe"
        } else {
            "docker"
        };
        for (environment, prefix) in [
            (Environment::Native, vec![native]),
            (
                Environment::Wsl("Ubuntu".into()),
                vec!["wsl.exe", "-d", "Ubuntu", "--", "docker"],
            ),
        ] {
            let launch = docker_shell(&environment, "Web_1.dev-2", |program| {
                assert_eq!(environment, Environment::Native);
                Some(PathBuf::from(program))
            })
            .unwrap();
            assert_eq!(launch.title, "Web_1.dev-2");
            let argv: Vec<_> = launch
                .command
                .get_argv()
                .iter()
                .map(|arg| arg.to_str().unwrap())
                .collect();
            assert_eq!(&argv[..prefix.len()], prefix);
            assert_eq!(
                &argv[prefix.len()..],
                [
                    "exec",
                    "-it",
                    "-e",
                    "TERM=xterm-256color",
                    "-e",
                    "COLORTERM=truecolor",
                    "Web_1.dev-2",
                    "sh",
                    "-c",
                    "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
                ]
            );
        }
    }

    #[tokio::test]
    async fn a_bad_container_ask_or_missing_docker_never_opens_a_host_shell() {
        assert_eq!(
            docker_shell(&Environment::Native, "web", |_| None).err(),
            Some(Refusal("Docker was not found on this computer.".into()))
        );
        for name in [
            "",
            "-it",
            ".abc",
            "_abc",
            "web;id",
            "web\n",
            "a/b",
            "one two",
            &"x".repeat(256),
        ] {
            assert!(
                docker_shell(&Environment::Native, name, |_| panic!("unexpected lookup")).is_err()
            );
        }
        assert!(
            docker_shell(&Environment::Native, &"1".repeat(255), |program| Some(
                program.into()
            ))
            .is_ok()
        );
        assert_eq!(
            launch(&Environment::Native, Some("sh"), None, Some("web"))
                .await
                .err(),
            Some(Refusal(
                "A container terminal chooses its own shell.".into()
            ))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_is_found_by_its_path_or_its_name_and_only_where_etc_shells_lists_it() {
        let listed = "# comment\n/bin/sh\n/usr/bin/sh\n";
        assert_eq!(listed_shell("sh", listed), Some(PathBuf::from("/bin/sh")));
        assert_eq!(
            listed_shell("/usr/bin/sh", listed),
            Some(PathBuf::from("/usr/bin/sh"))
        );
        assert_eq!(listed_shell("python3", listed), None);
        assert_eq!(listed_shell("/bin/sh -c id", listed), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_linux_terminal_refuses_a_wsl_environment() {
        for container in [None, Some("web")] {
            let refused = launch(&Environment::Wsl("Ubuntu".into()), None, None, container)
                .await
                .err();
            assert_eq!(
                refused,
                Some(Refusal("WSL terminals open only on Windows".into()))
            );
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_windows_terminal_names_its_shell_and_refuses_an_unknown_one() {
        let launched = launch(&Environment::Native, Some("cmd"), None, None)
            .await
            .ok()
            .unwrap();
        assert_eq!(launched.title, "cmd");
        assert!(
            launch(&Environment::Native, Some("bash"), None, None)
                .await
                .is_err()
        );
        let wsl = match launch(&Environment::Wsl("Ubuntu".into()), None, Some("/tmp"), None).await {
            Ok(launched) => launched,
            Err(refused) => {
                // A Windows without WSL.
                assert_eq!(refused.0, "wsl.exe was not found on this computer");
                return;
            }
        };
        assert_eq!(wsl.title, "Ubuntu");
        let argv: Vec<String> = wsl
            .command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(Path::new(&argv[0]).is_absolute() && is_wsl(OsStr::new(&argv[0])));
        assert_eq!(argv[1..], ["-d", "Ubuntu", "--cd", "/tmp"]);
    }
}
