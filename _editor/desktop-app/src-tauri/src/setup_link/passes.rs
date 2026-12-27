//! What a page of the editor's says of the passes it was asked for (`intentic://send-pass`), each for one download to go to a
//! sandbox that is not connected to the browser (browser/downloads/pass.rs).

use super::pairing::{offered, Paired};

#[derive(Debug, Clone, PartialEq)]
pub enum Passed {
    /// The page can be asked from now on.
    Listening,
    For {
        /// What the sending is called, which only the page asked was told.
        upload: String,
        /// Where the sandbox is and what it takes the file on; or its status, 0 where it was not reached, and its words.
        made: Result<Paired, (u16, Option<String>)>,
    },
}

/// The longest a sandbox's words may be.
const WORDS: usize = 300;

/// The link's values; none for an answer that is neither. Pure.
pub fn passed(get: impl Fn(&str) -> Option<String>) -> Option<Passed> {
    let Some(upload) = get("for") else {
        return Some(Passed::Listening);
    };
    let made = match get("code") {
        Some(code) => Ok(offered(&code, None)?),
        None => {
            let said = get("said").map(|said| {
                let shown = said.chars().filter(|char| !char.is_control());
                shown.take(WORDS).collect::<String>()
            });
            Err((
                get("status")?.parse().ok()?,
                said.filter(|said| !said.is_empty()),
            ))
        }
    };
    Some(Passed::For { upload, made })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(given: &[(&str, &str)]) -> Option<Passed> {
        passed(|name| {
            let found = given.iter().find(|(key, _)| *key == name);
            found.map(|(_, value)| value.to_string())
        })
    }

    #[test]
    fn a_pass_comes_as_a_pairing_code_does() {
        // `webextPairingCode({ url: "https://box.example", token: "iws_0123456789abcdef", name: "Box" })`, made by the contract.
        let code = "ixb1_eyJ1cmwiOiJodHRwczovL2JveC5leGFtcGxlIiwidG9rZW4iOiJpd3NfMDEyMzQ1Njc4OWFiY2RlZiIsIm5hbWUiOiJCb3gifQ";
        let Some(Passed::For { upload, made }) = read(&[("for", "u"), ("code", code)]) else {
            panic!("no pass");
        };
        let made = made.unwrap();
        assert_eq!(upload, "u");
        assert_eq!(
            (made.url.as_str(), made.token.as_str()),
            ("https://box.example", "iws_0123456789abcdef")
        );
        assert_eq!(read(&[("for", "u"), ("code", "ixb1_no")]), None);
    }

    #[test]
    fn and_why_there_is_none_in_the_sandboxs_words() {
        let none = |status, said: Option<&str>| {
            Some(Passed::For {
                upload: "u".into(),
                made: Err((status, said.map(str::to_string))),
            })
        };
        assert_eq!(
            read(&[("for", "u"), ("status", "403"), ("said", "Not\u{7} yours.")]),
            none(403, Some("Not yours."))
        );
        assert_eq!(read(&[("for", "u"), ("status", "0")]), none(0, None));
        assert_eq!(read(&[("for", "u")]), None);
        assert_eq!(read(&[]), Some(Passed::Listening));
    }
}
