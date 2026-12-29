//! WHAT IS NOT OURS IS FETCHED FROM WHOEVER MAKES IT, by its address, its size and its hash, which the app itself brings: the
//! browser's engine (engine/supply.rs), Cisco's decoder (engine/openh264.rs) and what pages are translated with
//! (translate/files.rs).

use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Write};
use std::path::Path;
use std::time::Duration;

/// How long a server may say nothing.
const SAYS_WITHIN: Duration = Duration::from_secs(60);

/// Has the `size` bytes at `url` in `part`, going on from what is there of it. `goes_on` hears how much that is each time
/// some more came, and says whether it is wanted still.
pub async fn brought(
    url: &str,
    size: u64,
    part: &Path,
    mut goes_on: impl FnMut(u64) -> bool,
) -> Result<(), String> {
    let length = || fs::metadata(part).map_or(0, |part| part.len());
    crate::tls::install_provider();
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(SAYS_WITHIN)
        .read_timeout(SAYS_WITHIN)
        .build()
        .map_err(|error| error.to_string())?;
    // As long as each time brings more of it.
    while length() < size {
        let had = length();
        if !goes_on(had) {
            return Err("nobody wants it any more".into());
        }
        let came = more(&client, (url, size), part, had, &mut goes_on).await;
        if length() <= had {
            return Err(came.err().unwrap_or_else(|| "nothing more came".into()));
        }
    }
    Ok(())
}

/// Adds to `part`, which has `had` bytes of the `size` there are, for as long as the server sends.
async fn more(
    client: &reqwest::Client,
    (url, size): (&str, u64),
    part: &Path,
    had: u64,
    goes_on: &mut impl FnMut(u64) -> bool,
) -> Result<(), String> {
    let said = |error: reqwest::Error| error.to_string();
    let mut asked = client.get(url);
    if had > 0 {
        asked = asked.header(reqwest::header::RANGE, format!("bytes={had}-"));
    }
    let answer = asked.send().await.map_err(said)?;
    let mut answer = answer.error_for_status().map_err(said)?;
    let is_rest = answer.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(is_rest)
        .truncate(!is_rest)
        .open(part)
        .map_err(|error| error.to_string())?;
    let mut has = if is_rest { had } else { 0 };
    while let Some(bytes) = answer.chunk().await.map_err(said)? {
        has += bytes.len() as u64;
        // What is too long is not it, whatever its hash would come to.
        if has > size {
            return Err("more came than it has".into());
        }
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        if !goes_on(has) {
            break;
        }
    }
    Ok(())
}

pub fn hash(file: &Path) -> io::Result<String> {
    let mut hashed = Sha256::new();
    let mut from = BufReader::with_capacity(1 << 20, File::open(file)?);
    loop {
        let bytes = io::BufRead::fill_buf(&mut from)?;
        if bytes.is_empty() {
            break;
        }
        hashed.update(bytes);
        let read = bytes.len();
        io::BufRead::consume(&mut from, read);
    }
    let digest = hashed.finalize();
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// A server that sends `bytes` from where it is asked to, `most` of them each time, and what was asked.
    fn server(bytes: Vec<u8>, most: usize) -> (String, std::sync::mpsc::Receiver<Option<usize>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/engine", listener.local_addr().unwrap());
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut asked = [0; 4096];
                let read = stream.read(&mut asked).unwrap();
                let asked = String::from_utf8_lossy(&asked[..read]).to_lowercase();
                let from: Option<usize> = asked
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|range| range.split('-').next()?.parse().ok());
                let _ = tell.send(from);
                let rest = &bytes[from.unwrap_or(0)..];
                let status = if from.is_some() {
                    "206 Partial Content"
                } else {
                    "200 OK"
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    rest.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&rest[..most.min(rest.len())]);
            }
        });
        (address, told)
    }

    #[test]
    fn a_line_that_breaks_goes_on_from_where_it_did() {
        let at = std::env::temp_dir().join(format!("fetching-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&at).unwrap();
        let part = at.join("part");
        let (url, told) = server(vec![7; 1000], 400);
        crate::tls::install_provider();
        let client = reqwest::Client::new();
        let length = || fs::metadata(&part).map_or(0, |part| part.len());
        for had in [0, 400, 800] {
            assert_eq!(length(), had);
            let _ = tauri::async_runtime::block_on(more(
                &client,
                (&url, 1000),
                &part,
                had,
                &mut |_| true,
            ));
        }
        assert_eq!(fs::read(&part).unwrap(), [7; 1000]);
        let asked: Vec<Option<usize>> = told.try_iter().collect();
        assert_eq!(asked, [None, Some(400), Some(800)]);

        let whole = |size, goes_on: bool| {
            let mut heard = Vec::new();
            let came =
                tauri::async_runtime::block_on(more(&client, (&url, size), &part, 0, &mut |had| {
                    heard.push(had);
                    goes_on
                }));
            (came, heard)
        };
        let (came, _) = whole(10, true);
        assert_eq!(came, Err("more came than it has".to_string()));
        let (came, heard) = whole(1000, false);
        assert!(came.is_ok() && heard.len() == 1, "nobody wants the rest");
        fs::remove_dir_all(at).unwrap();
    }
}
