use std::io::{self, Read, Write};

/* A TAR STREAM READ ONE ENTRY AT A TIME, every header block kept as it arrived.

Two archives pass through a live apply: `docker save`'s, whose entries are the image's blobs, and each new layer's, whose
entries are the files it changes. Neither is ever unpacked here. The first is read to pick a few blobs out; the second is
filtered (live_apply/whiteout.rs) and passed on to `tar -x` inside the container byte for byte, so whatever the layer
carries about a file (its owner, mode, times, extended attributes such as file capabilities, a hard link) reaches the
container exactly as the image has it, without this reader having to understand any of it. All it reads is what it
needs to decide: the path (ustar name and prefix, a PAX `path`, a GNU long name), the link target, the type and the size
(octal, base-256, or a PAX `size` for a blob past 8 GiB). */

pub const BLOCK: usize = 512;

/// What the headers in front of one entry may come to: a name, a few records.
const EXTENDED: u64 = 16 << 20;

/// One entry: what was read of it, and every header block in front of its data (PAX and GNU long-name blocks
/// included), verbatim.
#[derive(Debug, Clone)]
pub struct Entry {
    pub path: String,
    pub link: String,
    /// The main header's type flag (`0` file, `1` hard link, `2` symlink, `5` directory, `g` global PAX header…).
    pub kind: u8,
    /// How many data bytes follow the headers, before their padding.
    pub size: u64,
    pub headers: Vec<u8>,
}

impl Entry {
    pub fn is_file(&self) -> bool {
        self.kind == b'0' || self.kind == 0 || self.kind == b'7'
    }

    pub fn is_dir(&self) -> bool {
        self.kind == b'5'
    }
}

pub struct Reader<R> {
    inner: R,
}

/// The zero bytes that pad `size` up to a whole block.
pub fn padding(size: u64) -> u64 {
    (BLOCK as u64 - size % BLOCK as u64) % BLOCK as u64
}

fn bad(what: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.into())
}

/// A NUL-terminated header field as text.
fn field(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|b| *b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

/// A numeric header field: octal digits (space or NUL ended), or base-256 when its first byte has the high bit set.
fn number(bytes: &[u8]) -> io::Result<u64> {
    if bytes.first().is_some_and(|b| b & 0x80 != 0) {
        let mut value: u64 = u64::from(bytes[0] & 0x7f);
        for byte in &bytes[1..] {
            value = value
                .checked_mul(256)
                .and_then(|v| v.checked_add(u64::from(*byte)))
                .ok_or_else(|| bad("a tar size past 64 bits"))?;
        }
        return Ok(value);
    }
    let text = field(bytes);
    let digits = text.trim_matches(|c: char| c == ' ' || c == '\0');
    if digits.is_empty() {
        return Ok(0);
    }
    u64::from_str_radix(digits, 8)
        .map_err(|_| bad(format!("a tar number that is not octal: {digits:?}")))
}

/// Whether the header's checksum is right, by either of the two sums tar writers have used.
fn checksum_ok(block: &[u8; BLOCK]) -> bool {
    let Ok(said) = number(&block[148..156]) else {
        return false;
    };
    let mut unsigned: u64 = 0;
    let mut signed: i64 = 0;
    for (at, byte) in block.iter().enumerate() {
        let byte = if (148..156).contains(&at) {
            b' '
        } else {
            *byte
        };
        unsigned += u64::from(byte);
        signed += i64::from(byte as i8);
    }
    said == unsigned || i64::try_from(said).is_ok_and(|said| said == signed)
}

/// The `path`, `linkpath` and `size` records of a PAX extended header.
fn pax_records(data: &[u8]) -> (Option<String>, Option<String>, Option<u64>) {
    let (mut path, mut link, mut size) = (None, None, None);
    let mut rest = data;
    while !rest.is_empty() {
        let Some(space) = rest.iter().position(|b| *b == b' ') else {
            break;
        };
        let Some(length) = std::str::from_utf8(&rest[..space])
            .ok()
            .and_then(|text| text.parse::<usize>().ok())
        else {
            break;
        };
        if length <= space || length > rest.len() {
            break;
        }
        let record = &rest[space + 1..length];
        let record = record.strip_suffix(b"\n").unwrap_or(record);
        if let Some(eq) = record.iter().position(|b| *b == b'=') {
            let value = String::from_utf8_lossy(&record[eq + 1..]).into_owned();
            match &record[..eq] {
                b"path" => path = Some(value),
                b"linkpath" => link = Some(value),
                b"size" => size = value.parse().ok(),
                _ => {}
            }
        }
        rest = &rest[length..];
    }
    (path, link, size)
}

impl<R: Read> Reader<R> {
    pub fn new(inner: R) -> Self {
        Reader { inner }
    }

    /// What is left of the input, for reading it to the end.
    pub fn into_inner(self) -> R {
        self.inner
    }

    /// A whole block, or None at a clean end of input.
    fn block(&mut self) -> io::Result<Option<[u8; BLOCK]>> {
        let mut block = [0u8; BLOCK];
        let mut filled = 0;
        while filled < BLOCK {
            let read = self.inner.read(&mut block[filled..])?;
            if read == 0 {
                if filled == 0 {
                    return Ok(None);
                }
                return Err(bad("a tar stream that ends inside a header"));
            }
            filled += read;
        }
        Ok(Some(block))
    }

    /// The next entry, its data not yet read; None at the end of the archive.
    pub fn next(&mut self) -> io::Result<Option<Entry>> {
        let mut headers: Vec<u8> = Vec::new();
        let (mut long_name, mut long_link) = (None::<String>, None::<String>);
        let (mut pax_path, mut pax_link, mut pax_size) = (None, None, None);
        loop {
            let Some(block) = self.block()? else {
                return if headers.is_empty() {
                    Ok(None)
                } else {
                    Err(bad("a tar stream that ends after an extended header"))
                };
            };
            if block.iter().all(|b| *b == 0) {
                if !headers.is_empty() {
                    return Err(bad("an extended tar header with no entry after it"));
                }
                return Ok(None);
            }
            if !checksum_ok(&block) {
                return Err(bad("a tar header whose checksum is wrong"));
            }
            let kind = block[156];
            let size = number(&block[124..136])?;
            headers.extend_from_slice(&block);
            match kind {
                b'x' | b'L' | b'K' => {
                    if size > EXTENDED || headers.len() as u64 > EXTENDED {
                        return Err(bad("an extended tar header past 16 MiB"));
                    }
                    let data = self.read_data(size)?;
                    headers.extend_from_slice(&data);
                    headers.resize(headers.len() + padding(size) as usize, 0);
                    match kind {
                        b'x' => {
                            let (path, link, size) = pax_records(&data);
                            pax_path = path.or(pax_path);
                            pax_link = link.or(pax_link);
                            pax_size = size.or(pax_size);
                        }
                        b'L' => long_name = Some(field(&data)),
                        _ => long_link = Some(field(&data)),
                    }
                    self.skip_padding(size)?;
                }
                _ => {
                    // POSIX ustar splits a long name over `prefix` and `name`; the old GNU format keeps other fields there.
                    let posix = &block[257..263] == b"ustar\0";
                    let name = field(&block[0..100]);
                    let prefix = if posix {
                        field(&block[345..500])
                    } else {
                        String::new()
                    };
                    let ustar = if prefix.is_empty() {
                        name
                    } else {
                        format!("{prefix}/{name}")
                    };
                    let size = pax_size.unwrap_or(size);
                    if size > u64::MAX - BLOCK as u64 {
                        return Err(bad("a tar size past 64 bits"));
                    }
                    return Ok(Some(Entry {
                        path: pax_path.or(long_name).unwrap_or(ustar),
                        link: pax_link
                            .or(long_link)
                            .unwrap_or_else(|| field(&block[157..257])),
                        kind,
                        size,
                        headers,
                    }));
                }
            }
        }
    }

    /// The data of an extended header, no longer than [`EXTENDED`].
    fn read_data(&mut self, size: u64) -> io::Result<Vec<u8>> {
        let mut data = vec![0u8; size as usize];
        self.inner.read_exact(&mut data)?;
        Ok(data)
    }

    fn skip_padding(&mut self, size: u64) -> io::Result<()> {
        self.skip(padding(size))
    }

    fn skip(&mut self, bytes: u64) -> io::Result<()> {
        let copied = io::copy(&mut (&mut self.inner).take(bytes), &mut io::sink())?;
        if copied != bytes {
            return Err(bad("a tar stream that ends inside an entry"));
        }
        Ok(())
    }

    /// Passes over an entry's data and its padding.
    pub fn skip_data(&mut self, entry: &Entry) -> io::Result<()> {
        self.skip(entry.size + padding(entry.size))
    }

    /// Copies an entry's data, without its padding, into `out`, then passes over the padding.
    pub fn copy_data(&mut self, entry: &Entry, out: &mut dyn Write) -> io::Result<()> {
        let copied = io::copy(&mut (&mut self.inner).take(entry.size), out)?;
        if copied != entry.size {
            return Err(bad("a tar stream that ends inside an entry"));
        }
        self.skip_padding(entry.size)
    }

    /// The whole entry, headers, data and padding, into `out` byte for byte.
    pub fn pass(&mut self, entry: &Entry, out: &mut dyn Write) -> io::Result<()> {
        out.write_all(&entry.headers)?;
        let whole = entry.size + padding(entry.size);
        let copied = io::copy(&mut (&mut self.inner).take(whole), out)?;
        if copied != whole {
            return Err(bad("a tar stream that ends inside an entry"));
        }
        Ok(())
    }

    /// An entry's data read whole, for the small ones (a manifest, an image config).
    pub fn data(&mut self, entry: &Entry) -> io::Result<Vec<u8>> {
        let mut data = Vec::with_capacity(entry.size as usize);
        self.copy_data(entry, &mut data)?;
        Ok(data)
    }
}

/// The two zero blocks that end an archive.
pub fn finish(out: &mut dyn Write) -> io::Result<()> {
    out.write_all(&[0u8; BLOCK * 2])
}

/// Tar archives built in memory for the tests here and in whiteout.rs: ustar headers, a PAX header where a name does not
/// fit, nothing else.
#[cfg(test)]
pub mod build {
    use super::{padding, BLOCK};

    fn octal(out: &mut [u8], value: u64) {
        let text = format!("{value:0width$o}\0", width = out.len() - 1);
        out.copy_from_slice(text.as_bytes());
    }

    pub fn header(name: &str, link: &str, kind: u8, size: u64, mode: u64) -> [u8; BLOCK] {
        let mut block = [0u8; BLOCK];
        block[..name.len()].copy_from_slice(name.as_bytes());
        octal(&mut block[100..108], mode);
        octal(&mut block[108..116], 0);
        octal(&mut block[116..124], 0);
        octal(&mut block[124..136], size);
        octal(&mut block[136..148], 0);
        block[156] = kind;
        block[157..157 + link.len()].copy_from_slice(link.as_bytes());
        block[257..263].copy_from_slice(b"ustar\0");
        block[263..265].copy_from_slice(b"00");
        block[148..156].copy_from_slice(b"        ");
        let sum: u64 = block.iter().map(|b| u64::from(*b)).sum();
        let text = format!("{sum:06o}\0 ");
        block[148..156].copy_from_slice(text.as_bytes());
        block
    }

    #[derive(Default)]
    pub struct Archive(pub Vec<u8>);

    impl Archive {
        fn entry(mut self, name: &str, link: &str, kind: u8, data: &[u8], mode: u64) -> Self {
            if name.len() > 99 {
                let record = format!("path={name}\n");
                let mut length = record.len() + 3;
                while format!("{length} {record}").len() != length {
                    length += 1;
                }
                let pax = format!("{length} {record}");
                self.0
                    .extend_from_slice(&header("PaxHeader", "", b'x', pax.len() as u64, 0o644));
                self.0.extend_from_slice(pax.as_bytes());
                self.0
                    .resize(self.0.len() + padding(pax.len() as u64) as usize, 0);
                self.0
                    .extend_from_slice(&header("long", link, kind, data.len() as u64, mode));
            } else {
                self.0
                    .extend_from_slice(&header(name, link, kind, data.len() as u64, mode));
            }
            self.0.extend_from_slice(data);
            self.0
                .resize(self.0.len() + padding(data.len() as u64) as usize, 0);
            self
        }

        pub fn file(self, name: &str, data: &[u8]) -> Self {
            self.entry(name, "", b'0', data, 0o644)
        }

        pub fn dir(self, name: &str) -> Self {
            self.entry(name, "", b'5', b"", 0o755)
        }

        pub fn hardlink(self, name: &str, target: &str) -> Self {
            self.entry(name, target, b'1', b"", 0o644)
        }

        pub fn symlink(self, name: &str, target: &str) -> Self {
            self.entry(name, target, b'2', b"", 0o777)
        }

        pub fn done(mut self) -> Vec<u8> {
            self.0.extend_from_slice(&[0u8; BLOCK * 2]);
            self.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::build::Archive;
    use super::*;

    #[test]
    fn entries_are_read_with_their_data_and_a_pax_long_name() {
        let long = format!("usr/share/{}/file", "d".repeat(120));
        let bytes = Archive::default()
            .dir("etc/")
            .file("etc/a", b"hello")
            .file(&long, b"x")
            .symlink("bin", "usr/bin")
            .done();
        let mut reader = Reader::new(bytes.as_slice());
        let mut seen = Vec::new();
        while let Some(entry) = reader.next().unwrap() {
            let data = reader.data(&entry).unwrap();
            seen.push((entry.path.clone(), entry.kind, entry.link.clone(), data));
        }
        assert_eq!(
            seen,
            vec![
                ("etc/".to_string(), b'5', String::new(), vec![]),
                ("etc/a".to_string(), b'0', String::new(), b"hello".to_vec()),
                (long, b'0', String::new(), b"x".to_vec()),
                ("bin".to_string(), b'2', "usr/bin".to_string(), vec![]),
            ]
        );
    }

    #[test]
    fn a_passed_entry_is_byte_for_byte_what_came_in() {
        let bytes = Archive::default().file("a", b"12345").done();
        let mut reader = Reader::new(bytes.as_slice());
        let entry = reader.next().unwrap().unwrap();
        let mut out = Vec::new();
        reader.pass(&entry, &mut out).unwrap();
        assert_eq!(out, bytes[..BLOCK * 2]);
    }

    /// An archive that opens with a PAX header of these records.
    fn with_pax(records: &str, times: usize) -> Vec<u8> {
        let mut length = records.len() + 3;
        while format!("{length} {records}").len() != length {
            length += 1;
        }
        let data = format!("{length} {records}");
        let mut one = build::header("PaxHeader", "", b'x', data.len() as u64, 0o644).to_vec();
        one.extend_from_slice(data.as_bytes());
        one.resize(one.len() + padding(data.len() as u64) as usize, 0);
        let mut bytes = one.repeat(times);
        bytes.extend_from_slice(&Archive::default().file("a", b"12345").done());
        bytes
    }

    #[test]
    fn a_size_no_archive_has_stops_the_reading() {
        for size in [u64::MAX, u64::MAX - 511] {
            let bytes = with_pax(&format!("size={size}\n"), 1);
            assert!(Reader::new(bytes.as_slice()).next().is_err(), "{size}");
        }
        // One the archive does not hold is found missing, and nothing is set aside for it.
        let bytes = with_pax(&format!("size={}\n", 1u64 << 60), 1);
        let mut reader = Reader::new(bytes.as_slice());
        let entry = reader.next().unwrap().unwrap();
        assert!(reader.skip_data(&entry).is_err());
    }

    #[test]
    fn extended_headers_without_end_are_refused_before_they_are_all_held() {
        let megabyte = format!("comment={}\n", "c".repeat(1 << 20));
        let bytes = with_pax(&megabyte, 40);
        let mut left = bytes.as_slice();
        let refused = Reader::new(&mut left).next().unwrap_err();
        assert!(refused.to_string().contains("16 MiB"), "{refused}");
        assert!(left.len() > 20 << 20, "{} left unread", left.len());
        // A few of them are an archive like any other.
        let bytes = with_pax(&megabyte, 3);
        assert_eq!(
            Reader::new(bytes.as_slice()).next().unwrap().unwrap().path,
            "a"
        );
    }

    #[test]
    fn sizes_read_in_octal_and_in_base_256() {
        assert_eq!(number(b"00000000012\0").unwrap(), 10);
        let mut big = [0u8; 12];
        big[0] = 0x80;
        big[11] = 1;
        big[10] = 2;
        assert_eq!(number(&big).unwrap(), 513);
    }

    #[test]
    fn a_damaged_header_is_refused() {
        let mut bytes = Archive::default().file("a", b"x").done();
        bytes[0] = b'b';
        assert!(Reader::new(bytes.as_slice()).next().is_err());
    }
}
