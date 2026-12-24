//! The composer's own calls in the core: a picked file copied into the workspace for the next message, and who a new
//! conversation can be shown to. What the box holds is drafts.rs's.

use super::Client;
use super::act::uuid;
use super::daemon::Way;
use crate::bridge::Outcome;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::Accepted;
use crate::wire::seal::{HOUSE, SealHouse, SealMode};
use crate::wire::upload::{ATTACHMENTS, UPLOAD, file_name, upload_query};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use std::time::Duration;

/// How much of a file goes up in one request, and is held in memory. A phone's link drops more often than a desktop's, so
/// a part is smaller than the web editor's 32 MB: a long video goes up in pieces, and a failed piece is all a retry costs.
const PART_BYTES: usize = 8 * 1024 * 1024;

/// The waits before a part the network lost goes up again.
const PART_RETRIES: [Duration; 4] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(5),
];

impl Client {
    /// Copies `file` into the open sandbox's workspace under a folder of its own and answers where it went.
    pub(super) async fn upload(&self, file: &str, name: &str) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let local = file.to_owned();
        let file = Arc::new(on_disk(move || File::open(local)).await?);
        let path = format!("{ATTACHMENTS}/{}/{}", uuid()?, file_name(name));
        // An empty file is one empty part, which the daemon writes as an empty file.
        let mut offset = 0;
        loop {
            let sent = self.send_part(&sandbox, &file, &path, offset).await?;
            offset += sent as u64;
            if sent < PART_BYTES {
                return Ok(Outcome::Uploaded { path });
            }
        }
    }

    /// Sends the part of `file` at `offset`, again where the network lost it: the daemon writes it at its place, so twice
    /// is as once. Answers how long it was; at the file's end there is none to send, but for an empty file.
    async fn send_part(
        &self,
        sandbox: &str,
        file: &Arc<File>,
        path: &str,
        offset: u64,
    ) -> Result<usize, SessionError> {
        let route = format!("{}{}", UPLOAD.path, upload_query(path, offset));
        let mut retries = PART_RETRIES.iter();
        // allow(product-polling): a part the network lost goes up again after a pause, four times at most; nothing is
        // asked about in between
        loop {
            let sent = self
                .on_daemon(sandbox, Way::Held, |daemon| {
                    let (route, file) = (&route, file.clone());
                    async move {
                        // Read for each try: what a request took to send is gone with it.
                        let part = on_disk(move || part_at(&file, offset)).await?;
                        let length = part.len();
                        if length > 0 || offset == 0 {
                            let url = format!("{}{route}", daemon.base);
                            let _: Accepted = self
                                .http
                                .bytes(&url, Auth::Bearer(&daemon.token), part)
                                .await?;
                        }
                        Ok(length)
                    }
                })
                .await;
            match (sent, retries.next()) {
                (Err(error), Some(wait)) if passing(&error) => {
                    log::info!("a part of an upload failed: {error}");
                    tokio::time::sleep(*wait).await;
                }
                (sent, _) => return sent,
            }
        }
    }
}

/// Does what waits for the disk on a thread of its own.
async fn on_disk<T: Send + 'static>(
    work: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> Result<T, HttpError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| HttpError::Decode(error.to_string()))?
        .map_err(|error| HttpError::Decode(error.to_string()))
}

/// The part of `file` at `offset`: shorter than [`PART_BYTES`] only at the file's end.
fn part_at(mut file: &File, offset: u64) -> std::io::Result<Vec<u8>> {
    let mut part = Vec::new();
    file.seek(SeekFrom::Start(offset))?;
    file.take(PART_BYTES as u64).read_to_end(&mut part)?;
    Ok(part)
}

/// Whether sending the same again may work: the network lost it, or what stands in front of the sandbox was busy.
fn passing(error: &SessionError) -> bool {
    matches!(
        error,
        SessionError::Http(
            HttpError::Network(_)
                | HttpError::Idle
                | HttpError::Status {
                    status: 408 | 429 | 502 | 503 | 504,
                    ..
                }
        )
    )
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
        let house: SealHouse = self.read_open(HOUSE.path).await?;
        Ok(seal_of(&house))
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
