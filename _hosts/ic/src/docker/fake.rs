//! A `docker` that answers what a test scripts and does nothing: no test may reach this computer's own.
//!
//! It is a shell script in a folder of the test's own. A unit test sets the scene with [`World`], whose docker and whose
//! ic home are this thread's alone; a test of the whole program (tests/common) puts the same script first on PATH.

use std::path::{Path, PathBuf};

/// The scripted docker: what it answers, and what it was asked.
pub struct Docker {
    root: tempfile::TempDir,
}

/// Every call is written down with its newlines as spaces, and answered by the rule whose words are the longest that the
/// call holds. What came on a `-i` or `-` call's standard input is kept beside it.
const SCRIPT: &str = r#"#!/bin/sh
root='@root@'
line=$(printf '%s' "$*" | tr '\n' ' ')
mkdir -p "$root/calls"
at=0
while ! mkdir "$root/calls/$at" 2>/dev/null; do at=$((at + 1)); done
printf '%s\n' "$line" > "$root/calls/$at/line"
case " $line " in
  *" -i "* | *" - ") cat > "$root/calls/$at/stdin" ;;
esac
best= size=-1
for rule in "$root"/rules/*; do
  [ -d "$rule" ] || continue
  IFS= read -r words < "$rule/words"
  case " $line " in
    *" $words"*) if [ "${#words}" -gt "$size" ]; then best=$rule size=${#words}; fi ;;
  esac
done
if [ -z "$best" ]; then
  echo "nothing is scripted for: docker $line" >&2
  exit 125
fi
turn=0
while ! mkdir "$best/turn$turn" 2>/dev/null; do turn=$((turn + 1)); done
while [ ! -e "$best/$turn.sh" ]; do turn=$((turn - 1)); done
rule=$best/$turn
. "$best/$turn.sh"
"#;

/// Writes a program that is about to be run, from a process of its own. Were it open for writing in this one, a program
/// another test starts at that moment would hold it open too until it is running, and Linux runs no file that somebody
/// has open for writing ("Text file busy"): now and then a call would find no docker.
#[cfg(unix)]
fn write_program(program: &Path, text: &str) {
    use std::io::Write;
    let mut writer = std::process::Command::new("/bin/sh")
        .args(["-c", "cat > \"$0\" && chmod 755 \"$0\""])
        .arg(program)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .expect("a shell to write the scripted docker");
    let mut stdin = writer.stdin.take().expect("the shell's input");
    stdin.write_all(text.as_bytes()).unwrap();
    drop(stdin);
    assert!(writer.wait().unwrap().success(), "{program:?} not written");
}

#[cfg(not(unix))]
fn write_program(program: &Path, text: &str) {
    std::fs::write(program, text).unwrap();
}

/// One answer.
#[derive(Clone)]
pub enum Reply {
    /// Exit 0 with this on standard output.
    Said(String),
    /// Exit 0 with this on standard error too, as `docker run -d` warns.
    Warned(String),
    /// Exit 1 with this on standard error.
    Refused(String),
    /// `docker cp`: this file at the call's last argument.
    Copied(Vec<u8>),
    /// `docker cp`: a link to this path at the call's last argument, as docker brings one out.
    Linked(String),
    /// A shell script of the test's own: `$@` is the call, `$root` a folder to keep things in.
    Runs(String),
}

impl Docker {
    #[allow(clippy::new_without_default)] // it makes files
    pub fn new() -> Docker {
        let root = tempfile::tempdir().expect("a folder for the scripted docker");
        let docker = Docker { root };
        for folder in ["bin", "rules", "calls"] {
            std::fs::create_dir_all(docker.root().join(folder)).unwrap();
        }
        let script = SCRIPT.replace("@root@", &docker.root().to_string_lossy());
        write_program(&docker.program(), &script);
        docker.said("--version", "Docker version 29.0.0, build scripted");
        docker
    }

    /// Its own folder, `$root` to a [`Reply::Runs`].
    pub fn root(&self) -> &Path {
        self.root.path()
    }

    pub fn bin(&self) -> PathBuf {
        self.root().join("bin")
    }

    pub fn program(&self) -> PathBuf {
        self.bin().join("docker")
    }

    /// Answers a call that holds `words` (whole ones, but for the last, which may be a beginning), in place of what they
    /// were answered with before.
    pub fn on(&self, words: &str, reply: Reply) {
        self.in_turn(words, &[reply]);
    }

    /// [`Docker::on`] with one answer after another; the last stays.
    pub fn in_turn(&self, words: &str, replies: &[Reply]) {
        let words = words.replace('\n', " ");
        let rules = self.root().join("rules");
        let same = |rule: &PathBuf| {
            std::fs::read_to_string(rule.join("words"))
                .is_ok_and(|had| had.trim_end() == words.trim_end())
        };
        let had: Vec<PathBuf> = std::fs::read_dir(&rules)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .collect();
        for old in had.iter().filter(|rule| same(rule)) {
            std::fs::remove_dir_all(old).unwrap();
        }
        let rule = (0..)
            .map(|at| rules.join(format!("{at:04}")))
            .find(|rule| !rule.exists())
            .expect("a free number");
        std::fs::create_dir(&rule).unwrap();
        for (turn, reply) in replies.iter().enumerate() {
            let file = |text: &[u8]| std::fs::write(rule.join(turn.to_string()), text).unwrap();
            let script = match reply {
                Reply::Said(text) => {
                    file(text.as_bytes());
                    "cat \"$rule\"".to_string()
                }
                Reply::Warned(text) => {
                    file(text.as_bytes());
                    "cat \"$rule\" >&2".to_string()
                }
                Reply::Refused(text) => {
                    file(text.as_bytes());
                    "cat \"$rule\" >&2; exit 1".to_string()
                }
                Reply::Copied(bytes) => {
                    file(bytes);
                    "for dest; do :; done; cat \"$rule\" > \"$dest\"".to_string()
                }
                Reply::Linked(to) => {
                    file(to.as_bytes());
                    "for dest; do :; done; ln -s \"$(cat \"$rule\")\" \"$dest\"".to_string()
                }
                Reply::Runs(script) => script.clone(),
            };
            std::fs::write(rule.join(format!("{turn}.sh")), script).unwrap();
        }
        // Last, so a call at the same moment never meets half a rule.
        std::fs::write(rule.join("words"), format!("{words}\n")).unwrap();
    }

    pub fn said(&self, words: &str, text: impl AsRef<str>) {
        self.on(words, Reply::Said(text.as_ref().to_string()));
    }

    pub fn refused(&self, words: &str, text: impl AsRef<str>) {
        self.on(words, Reply::Refused(text.as_ref().to_string()));
    }

    pub fn copies(&self, words: &str, content: impl AsRef<[u8]>) {
        self.on(words, Reply::Copied(content.as_ref().to_vec()));
    }

    /// Every call so far, in order, without the word `docker`.
    pub fn ran(&self) -> Vec<String> {
        self.calls("line")
            .into_iter()
            .map(|(_, line)| String::from_utf8_lossy(&line).trim_end().to_string())
            .collect()
    }

    /// The calls that hold `words`.
    pub fn ran_with(&self, words: &str) -> Vec<String> {
        self.ran()
            .into_iter()
            .filter(|line| format!(" {line}").contains(&format!(" {words}")))
            .collect()
    }

    /// What the last call that holds `words` was given on its standard input.
    pub fn given(&self, words: &str) -> Option<Vec<u8>> {
        self.all_given(words).pop()
    }

    /// What each call that holds `words` was given on its standard input.
    pub fn all_given(&self, words: &str) -> Vec<Vec<u8>> {
        let ran = self.ran();
        self.calls("stdin")
            .into_iter()
            .filter(|(at, _)| format!(" {}", ran[*at]).contains(&format!(" {words}")))
            .map(|(_, bytes)| bytes)
            .collect()
    }

    /// Forgets what was asked, before the part of a test that counts.
    pub fn forget(&self) {
        let calls = self.root().join("calls");
        std::fs::remove_dir_all(&calls).unwrap();
        std::fs::create_dir(&calls).unwrap();
    }

    fn calls(&self, file: &str) -> Vec<(usize, Vec<u8>)> {
        (0..)
            .map(|at| self.root().join("calls").join(at.to_string()))
            .take_while(|call| call.exists())
            .enumerate()
            .filter_map(|(at, call)| std::fs::read(call.join(file)).ok().map(|bytes| (at, bytes)))
            .collect()
    }
}
