//! A file copied into the workspace, which a message then names as an attachment.

use super::endpoint::{Endpoint, query};

/// Writes one file under the workspace from the raw bytes of the body, creating its folders: `?path=` names it, and
/// `?offset=` places a part of a file sent in parts. Answers `{ ok: true }` (`act::Accepted`).
pub const UPLOAD: Endpoint = Endpoint::post("/workspace/upload");

/// Where the web editor puts a file attached in its composer, and so where the app puts one: a folder of its own per
/// file, so two files of one name never meet. Visible and deletable in the workspace's tree.
pub const ATTACHMENTS: &str = ".intentic/records/artifacts/attachments";

/// The query for one part of an upload to `path`, starting `offset` bytes in.
pub fn upload_query(path: &str, offset: usize) -> String {
    query(&[
        ("path", Some(path.to_owned())),
        ("offset", Some(offset.to_string())),
    ])
}

/// A file name as a workspace path's last segment: what follows the last slash, with no `..`, never empty.
pub fn file_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    match last {
        "" | "." | ".." => "file".to_owned(),
        other => other.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_part_and_a_file() {
        assert_eq!(
            upload_query(".intentic/records/artifacts/attachments/u1/a b.png", 0),
            "?path=.intentic%2Frecords%2Fartifacts%2Fattachments%2Fu1%2Fa%20b.png&offset=0"
        );
        assert_eq!(file_name("../../etc/passwd"), "passwd");
        assert_eq!(file_name("IMG_0001.jpg"), "IMG_0001.jpg");
        assert_eq!(file_name("dir/"), "file");
        assert_eq!(file_name(".."), "file");
    }
}
