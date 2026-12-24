//! The composer's own calls in the core: a picked file copied into the workspace for the next message, and who a new
//! conversation can be shown to. What the box holds is drafts.rs's.

use super::Client;
use super::act::uuid;
use crate::bridge::Outcome;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::Accepted;
use crate::wire::seal::{HOUSE, SealHouse, SealMode};
use crate::wire::upload::{ATTACHMENTS, UPLOAD, file_name, upload_query};

/// How much of a file goes up in one request. A phone's link drops more often than a desktop's, so a part is smaller
/// than the web editor's 32 MB: a long video goes up in pieces, and a failed piece is all a retry costs.
const PART_BYTES: usize = 8 * 1024 * 1024;

impl Client {
    /// Copies `file` into the open sandbox's workspace under a folder of its own and answers where it went.
    pub(super) async fn upload(&self, file: &str, name: &str) -> Result<Outcome, SessionError> {
        let sandbox = self
            .state
            .lock()
            .await
            .open
            .clone()
            .ok_or(SessionError::NoAddress)?;
        let (base, token) = self.daemon(&sandbox).await.ok_or(SessionError::NoAddress)?;
        let local = file.to_owned();
        let bytes = tokio::task::spawn_blocking(move || std::fs::read(local))
            .await
            .map_err(|error| SessionError::Http(HttpError::Decode(error.to_string())))?
            .map_err(|error| SessionError::Http(HttpError::Decode(error.to_string())))?;
        let path = format!("{ATTACHMENTS}/{}/{}", uuid(), file_name(name));
        // An empty file is one empty part, which the daemon writes as an empty file.
        let mut offset = 0;
        loop {
            let end = (offset + PART_BYTES).min(bytes.len());
            let url = format!("{base}{}{}", UPLOAD.path, upload_query(&path, offset));
            let _: Accepted = self
                .http
                .bytes(&url, Auth::Bearer(&token), bytes[offset..end].to_vec())
                .await?;
            offset = end;
            if offset >= bytes.len() {
                break;
            }
        }
        Ok(Outcome::Uploaded { path })
    }
}

/// Whether a new conversation can be private under `house`, and whether it starts so.
fn seal_of(house: &SealHouse) -> Outcome {
    Outcome::Seal {
        offered: house.mode != SealMode::Everyone,
        starts_private: house.starts_private,
    }
}

impl Client {
    pub(super) async fn seal(&self) -> Result<Outcome, SessionError> {
        let sandbox = self
            .state
            .lock()
            .await
            .open
            .clone()
            .ok_or(SessionError::NoAddress)?;
        let (base, token) = self.daemon(&sandbox).await.ok_or(SessionError::NoAddress)?;
        let house = self
            .http
            .json::<SealHouse>(
                reqwest::Method::GET,
                &format!("{base}{}", HOUSE.path),
                Auth::Bearer(&token),
                &[],
                None::<&()>,
            )
            .await?;
        Ok(seal_of(&house.value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_private_only_where_the_house_lets_one_choose() {
        let house = |mode: &str, starts_private: bool| -> SealHouse {
            serde_json::from_value(serde_json::json!({
                "mode": mode, "startsPrivate": starts_private, "locked": false, "twoPerson": false,
                "hosted": true, "sealed": 0
            }))
            .unwrap()
        };
        assert_eq!(
            seal_of(&house("everyone", false)),
            Outcome::Seal {
                offered: false,
                starts_private: false
            }
        );
        assert_eq!(
            seal_of(&house("chooses", true)),
            Outcome::Seal {
                offered: true,
                starts_private: true
            }
        );
        assert_eq!(
            seal_of(&house("private", true)),
            Outcome::Seal {
                offered: true,
                starts_private: true
            }
        );
    }
}
