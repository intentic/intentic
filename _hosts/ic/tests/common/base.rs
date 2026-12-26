//! The base of an Intentic OS machine that stands in a test's folder.

use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::os::unix::net::UnixListener;
use std::path::Path;

use serde_json::Value;

/// Both of its sockets under `root`, each request answered by `answer` for as long as the test runs.
pub fn answers(root: &Path, answer: impl Fn(&Value) -> Value + Clone + Send + 'static) {
    let run = root.join("run/os");
    fs::create_dir_all(&run).unwrap();
    for socket in ["status.sock", "owner.sock"] {
        let listener = UnixListener::bind(run.join(socket)).unwrap();
        let answer = answer.clone();
        std::thread::spawn(move || {
            for asked in listener.incoming() {
                let mut asked = asked.unwrap();
                let mut line = String::new();
                BufReader::new(&asked).read_line(&mut line).unwrap();
                let said = answer(&serde_json::from_str(&line).unwrap());
                writeln!(asked, "{said}").unwrap();
            }
        });
    }
}
