//! Linux's cameras through V4L2, by its ioctls on libc alone (no v4l crate, no libv4l): every `/dev/video*` whose
//! device capabilities say VIDEO_CAPTURE and STREAMING (a UVC camera's metadata node says neither, and is left out),
//! its formats enumerated (MJPG and JPEG passed on as they come, YUYV, NV12 and GREY encoded here), its controls
//! through QUERYCTRL/QUERYMENU/G_CTRL/S_CTRL over the user and camera classes, and its frames by mmap streaming. A
//! camera's id hashes its `/dev/v4l/by-path` link, which stays the same across replugs into the same port.
//!
//! Compiled and unit-tested (the ioctl numbers and struct sizes, the control mapping) with no camera on the machine it
//! was written on: unverified against hardware.

use std::ffi::CString;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};

use super::choose::camera_id;
use super::platform::{
    Cameras, Control, ControlType, Device, Encoding, Facing, Format, Formats, Image, Kind, Listed,
    MenuOption, Refused, Setting, Shot,
};
use crate::audio::clock::mono_ns;

pub struct Linux;

// The ioctl numbers, as <linux/videodev2.h>'s _IOR/_IOW/_IOWR make them on Linux (generic ioctl encoding).
const fn ioc(dir: u64, nr: u64, size: usize) -> u64 {
    (dir << 30) | ((size as u64) << 16) | ((b'V' as u64) << 8) | nr
}
const READ: u64 = 2;
const WRITE: u64 = 1;
const VIDIOC_QUERYCAP: u64 = ioc(READ, 0, size_of::<Capability>());
const VIDIOC_ENUM_FMT: u64 = ioc(READ | WRITE, 2, size_of::<FmtDesc>());
const VIDIOC_G_FMT: u64 = ioc(READ | WRITE, 4, size_of::<V4l2Format>());
const VIDIOC_S_FMT: u64 = ioc(READ | WRITE, 5, size_of::<V4l2Format>());
const VIDIOC_REQBUFS: u64 = ioc(READ | WRITE, 8, size_of::<RequestBuffers>());
const VIDIOC_QUERYBUF: u64 = ioc(READ | WRITE, 9, size_of::<Buffer>());
const VIDIOC_QBUF: u64 = ioc(READ | WRITE, 15, size_of::<Buffer>());
const VIDIOC_DQBUF: u64 = ioc(READ | WRITE, 17, size_of::<Buffer>());
const VIDIOC_STREAMON: u64 = ioc(WRITE, 18, size_of::<i32>());
const VIDIOC_STREAMOFF: u64 = ioc(WRITE, 19, size_of::<i32>());
const VIDIOC_G_PARM: u64 = ioc(READ | WRITE, 21, size_of::<StreamParm>());
const VIDIOC_S_PARM: u64 = ioc(READ | WRITE, 22, size_of::<StreamParm>());
const VIDIOC_G_CTRL: u64 = ioc(READ | WRITE, 27, size_of::<V4l2Control>());
const VIDIOC_S_CTRL: u64 = ioc(READ | WRITE, 28, size_of::<V4l2Control>());
const VIDIOC_QUERYCTRL: u64 = ioc(READ | WRITE, 36, size_of::<QueryCtrl>());
const VIDIOC_QUERYMENU: u64 = ioc(READ | WRITE, 37, size_of::<QueryMenu>());
const VIDIOC_ENUM_FRAMESIZES: u64 = ioc(READ | WRITE, 74, size_of::<FrmSizeEnum>());
const VIDIOC_ENUM_FRAMEINTERVALS: u64 = ioc(READ | WRITE, 75, size_of::<FrmIvalEnum>());

const CAP_VIDEO_CAPTURE: u32 = 0x0000_0001;
const CAP_STREAMING: u32 = 0x0400_0000;
const CAP_DEVICE_CAPS: u32 = 0x8000_0000;
const BUF_TYPE_VIDEO_CAPTURE: u32 = 1;
const MEMORY_MMAP: u32 = 1;
const FIELD_NONE: u32 = 1;
const FRMSIZE_DISCRETE: u32 = 1;
const FRMIVAL_DISCRETE: u32 = 1;
const BUF_FLAG_ERROR: u32 = 0x0040;
const BUF_FLAG_TIMESTAMP_MASK: u32 = 0xe000;
const BUF_FLAG_TIMESTAMP_MONOTONIC: u32 = 0x2000;
const CTRL_FLAG_DISABLED: u32 = 0x0001;
const CTRL_FLAG_READ_ONLY: u32 = 0x0004;
const CTRL_FLAG_WRITE_ONLY: u32 = 0x0040;
const CTRL_FLAG_NEXT_CTRL: u32 = 0x8000_0000;
const CTRL_TYPE_INTEGER: u32 = 1;
const CTRL_TYPE_BOOLEAN: u32 = 2;
const CTRL_TYPE_MENU: u32 = 3;
const CTRL_TYPE_INTEGER_MENU: u32 = 9;

const fn fourcc(code: &[u8; 4]) -> u32 {
    (code[0] as u32) | ((code[1] as u32) << 8) | ((code[2] as u32) << 16) | ((code[3] as u32) << 24)
}
const MJPG: u32 = fourcc(b"MJPG");
const JPEG: u32 = fourcc(b"JPEG");
const YUYV: u32 = fourcc(b"YUYV");
const NV12: u32 = fourcc(b"NV12");
const GREY: u32 = fourcc(b"GREY");

/// The pixel formats remoted takes, best first within each encoding: the camera's JPEG, then the raw ones it encodes.
const TAKEN: [(u32, Encoding); 5] = [
    (MJPG, Encoding::Mjpeg),
    (JPEG, Encoding::Mjpeg),
    (YUYV, Encoding::Raw),
    (NV12, Encoding::Raw),
    (GREY, Encoding::Raw),
];

#[repr(C)]
#[derive(Default)]
struct Capability {
    driver: [u8; 16],
    card: [u8; 32],
    bus_info: [u8; 32],
    version: u32,
    capabilities: u32,
    device_caps: u32,
    reserved: [u32; 3],
}

#[repr(C)]
#[derive(Default)]
struct FmtDesc {
    index: u32,
    kind: u32,
    flags: u32,
    description: [u8; 32],
    pixelformat: u32,
    mbus_code: u32,
    reserved: [u32; 3],
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct PixFormat {
    width: u32,
    height: u32,
    pixelformat: u32,
    field: u32,
    bytesperline: u32,
    sizeimage: u32,
    colorspace: u32,
    private: u32,
    flags: u32,
    ycbcr_enc: u32,
    quantization: u32,
    xfer_func: u32,
}

/// `struct v4l2_format`: its union is 200 bytes, 8-aligned (a pointer in `v4l2_window`), so it starts at 8.
#[repr(C)]
struct V4l2Format {
    kind: u32,
    pad: u32,
    pix: PixFormat,
    rest: [u8; 200 - size_of::<PixFormat>()],
}

impl Default for V4l2Format {
    fn default() -> V4l2Format {
        V4l2Format {
            kind: BUF_TYPE_VIDEO_CAPTURE,
            pad: 0,
            pix: PixFormat::default(),
            rest: [0; 200 - size_of::<PixFormat>()],
        }
    }
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Fract {
    numerator: u32,
    denominator: u32,
}

#[repr(C)]
#[derive(Default)]
struct CaptureParm {
    capability: u32,
    capturemode: u32,
    timeperframe: Fract,
    extendedmode: u32,
    readbuffers: u32,
    reserved: [u32; 4],
}

/// `struct v4l2_streamparm`: a 200-byte union, 4-aligned.
#[repr(C)]
struct StreamParm {
    kind: u32,
    capture: CaptureParm,
    rest: [u8; 200 - size_of::<CaptureParm>()],
}

impl Default for StreamParm {
    fn default() -> StreamParm {
        StreamParm {
            kind: BUF_TYPE_VIDEO_CAPTURE,
            capture: CaptureParm::default(),
            rest: [0; 200 - size_of::<CaptureParm>()],
        }
    }
}

#[repr(C)]
#[derive(Default)]
struct FrmSizeEnum {
    index: u32,
    pixel_format: u32,
    kind: u32,
    /// discrete: width, height; stepwise: min_width, max_width, step_width, min_height, max_height, step_height.
    size: [u32; 6],
    reserved: [u32; 2],
}

#[repr(C)]
#[derive(Default)]
struct FrmIvalEnum {
    index: u32,
    pixel_format: u32,
    width: u32,
    height: u32,
    kind: u32,
    /// discrete: one fraction; stepwise: min, max, step.
    interval: [Fract; 3],
    reserved: [u32; 2],
}

#[repr(C)]
#[derive(Default)]
struct RequestBuffers {
    count: u32,
    kind: u32,
    memory: u32,
    capabilities: u32,
    flags: u8,
    reserved: [u8; 3],
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Timeval {
    sec: libc::time_t,
    usec: libc::suseconds_t,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Timecode {
    kind: u32,
    flags: u32,
    frames: u8,
    seconds: u8,
    minutes: u8,
    hours: u8,
    userbits: [u8; 4],
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Buffer {
    index: u32,
    kind: u32,
    bytesused: u32,
    flags: u32,
    field: u32,
    timestamp: Timeval,
    timecode: Timecode,
    sequence: u32,
    memory: u32,
    /// `m`: the mmap offset for MEMORY_MMAP (a union with a pointer, so pointer-sized).
    offset: usize,
    length: u32,
    reserved2: u32,
    request_fd: u32,
}

#[repr(C)]
#[derive(Default)]
struct QueryCtrl {
    id: u32,
    kind: u32,
    name: [u8; 32],
    minimum: i32,
    maximum: i32,
    step: i32,
    default_value: i32,
    flags: u32,
    reserved: [u32; 2],
}

/// `struct v4l2_querymenu`, packed: a 32-byte name or an i64 value.
#[repr(C, packed)]
#[derive(Default)]
struct QueryMenu {
    id: u32,
    index: u32,
    name: [u8; 32],
    reserved: u32,
}

#[repr(C)]
#[derive(Default)]
struct V4l2Control {
    id: u32,
    value: i32,
}

#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(size_of::<Capability>() == 104);
    assert!(size_of::<FmtDesc>() == 64);
    assert!(size_of::<V4l2Format>() == 208);
    assert!(size_of::<StreamParm>() == 204);
    assert!(size_of::<FrmSizeEnum>() == 44);
    assert!(size_of::<FrmIvalEnum>() == 52);
    assert!(size_of::<RequestBuffers>() == 20);
    assert!(size_of::<Buffer>() == 88);
    assert!(size_of::<QueryCtrl>() == 68);
    assert!(size_of::<QueryMenu>() == 44);
};

/// One ioctl, again on EINTR.
fn ioctl<T>(fd: &OwnedFd, request: u64, arg: &mut T) -> std::io::Result<()> {
    loop {
        // SAFETY: `arg` is the struct this request reads and writes, of the size its number encodes.
        let rc = unsafe { libc::ioctl(fd.as_raw_fd(), request as _, arg as *mut T) };
        if rc >= 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn text(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_owned()
}

fn open_node(path: &Path) -> std::io::Result<OwnedFd> {
    let path = CString::new(path.as_os_str().as_encoded_bytes()).map_err(std::io::Error::other)?;
    // SAFETY: a NUL-terminated path; the descriptor is owned from here.
    let fd = unsafe {
        libc::open(
            path.as_ptr(),
            libc::O_RDWR | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: a descriptor just opened and owned by no one else.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn refusal(path: &Path, error: &std::io::Error, doing: &str) -> Refused {
    match error.raw_os_error() {
        Some(libc::EBUSY) => Refused::Busy(format!(
            "{} is in use by another program ({doing}: {error})",
            path.display()
        )),
        Some(libc::EACCES | libc::EPERM) => Refused::Unavailable(format!(
            "remoted may not open {} ({error}): is this user in the `video` group?",
            path.display()
        )),
        Some(libc::ENOENT | libc::ENODEV | libc::ENXIO) => {
            Refused::NoSuch(format!("{} is gone (unplugged?)", path.display()))
        }
        _ => Refused::Unavailable(format!("{doing} {}: {error}", path.display())),
    }
}

/// One capture node: its path, its by-path link's name where it has one, and what QUERYCAP says.
struct Node {
    path: PathBuf,
    card: String,
    stable: String,
}

/// `/dev/video<N>` in number order, each with the `/dev/v4l/by-path` link pointing at it (its stable name).
fn nodes() -> Vec<(PathBuf, Option<String>)> {
    let mut by_path = Vec::new();
    if let Ok(links) = std::fs::read_dir("/dev/v4l/by-path") {
        for link in links.flatten() {
            if let Ok(target) = std::fs::canonicalize(link.path()) {
                by_path.push((target, link.file_name().to_string_lossy().into_owned()));
            }
        }
    }
    let mut videos: Vec<(u32, PathBuf)> = std::fs::read_dir("/dev")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let number = name.strip_prefix("video")?.parse().ok()?;
            Some((number, entry.path()))
        })
        .collect();
    videos.sort();
    videos
        .into_iter()
        .map(|(_, path)| {
            let link = by_path
                .iter()
                .find(|(target, _)| *target == path)
                .map(|(_, name)| name.clone());
            (path, link)
        })
        .collect()
}

/// Whether a node captures video by streaming (a camera's metadata node does neither).
fn captures(cap: &Capability) -> bool {
    let caps = if cap.capabilities & CAP_DEVICE_CAPS != 0 {
        cap.device_caps
    } else {
        cap.capabilities
    };
    caps & CAP_VIDEO_CAPTURE != 0 && caps & CAP_STREAMING != 0
}

fn pixel_formats(fd: &OwnedFd) -> Vec<u32> {
    let mut out = Vec::new();
    for index in 0..64 {
        let mut desc = FmtDesc {
            index,
            kind: BUF_TYPE_VIDEO_CAPTURE,
            ..FmtDesc::default()
        };
        if ioctl(fd, VIDIOC_ENUM_FMT, &mut desc).is_err() {
            break;
        }
        out.push(desc.pixelformat);
    }
    out
}

/// An infrared camera (Windows Hello's, on Linux a second node) sends grey alone.
fn kind_of(pixel_formats: &[u32]) -> Kind {
    let colour = pixel_formats
        .iter()
        .any(|&f| f != GREY && f != fourcc(b"Y16 ") && f != fourcc(b"Y10 "));
    if !pixel_formats.is_empty() && !colour {
        Kind::Infrared
    } else {
        Kind::Color
    }
}

impl Linux {
    fn listed(&self) -> Vec<(Listed, Option<Node>)> {
        let mut out = Vec::new();
        for (path, link) in nodes() {
            let fd = match open_node(&path) {
                Ok(fd) => fd,
                Err(error) => {
                    // A node it may not open is still a camera the person should hear of, by its path.
                    if matches!(error.raw_os_error(), Some(libc::EACCES | libc::EPERM)) {
                        let stable = link.unwrap_or_else(|| path.display().to_string());
                        let label = path.display().to_string();
                        out.push((
                            Listed {
                                id: camera_id(&label, &stable),
                                label,
                                kind: Kind::Color,
                                facing: Facing::Unknown,
                                available: false,
                                reason: Some(refusal(&path, &error, "opening").words().to_owned()),
                            },
                            None,
                        ));
                    }
                    continue;
                }
            };
            let mut cap = Capability::default();
            if ioctl(&fd, VIDIOC_QUERYCAP, &mut cap).is_err() || !captures(&cap) {
                continue;
            }
            let card = text(&cap.card);
            let stable = link.unwrap_or_else(|| format!("{}/{card}", text(&cap.bus_info)));
            let kind = kind_of(&pixel_formats(&fd));
            out.push((
                Listed {
                    id: camera_id(&card, &stable),
                    label: card.clone(),
                    kind,
                    facing: Facing::Unknown,
                    available: true,
                    reason: None,
                },
                Some(Node { path, card, stable }),
            ));
        }
        out
    }
}

impl Cameras for Linux {
    fn backend(&self) -> bool {
        true
    }

    fn list(&self) -> Vec<Listed> {
        self.listed()
            .into_iter()
            .map(|(listed, _)| listed)
            .collect()
    }

    fn open(&self, id: &str) -> Result<Box<dyn Device>, Refused> {
        let Some((listed, node)) = self
            .listed()
            .into_iter()
            .find(|(listed, _)| listed.id == id)
        else {
            return Err(Refused::NoSuch(format!(
                "this computer has no camera {id} now"
            )));
        };
        let Some(node) = node else {
            return Err(Refused::Unavailable(listed.reason.unwrap_or_default()));
        };
        let fd = open_node(&node.path).map_err(|e| refusal(&node.path, &e, "opening"))?;
        log::debug!(
            "camera {id}: {} ({}, {})",
            node.path.display(),
            node.card,
            node.stable
        );
        Ok(Box::new(V4l2 {
            fd,
            path: node.path,
            maps: Vec::new(),
            streaming: false,
            capturing: None,
        }))
    }
}

/// One mmap'd buffer the driver fills.
struct Map {
    at: *mut libc::c_void,
    length: usize,
}

/// What a running capture captures in: the native format, its pixel format and its rows.
struct Capturing {
    pixel_format: u32,
    width: u32,
    height: u32,
    bytes_per_line: usize,
}

struct V4l2 {
    fd: OwnedFd,
    path: PathBuf,
    maps: Vec<Map>,
    streaming: bool,
    capturing: Option<Capturing>,
}

// SAFETY: the mmap'd buffers are this device's alone and touched only from the thread holding it.
unsafe impl Send for V4l2 {}

impl Drop for V4l2 {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A frame interval as frames a second.
fn fps_of(interval: Fract) -> Option<f64> {
    (interval.numerator > 0 && interval.denominator > 0)
        .then(|| f64::from(interval.denominator) / f64::from(interval.numerator))
}

/// Rounded as the formats list says it, so 30000/1001 is 29.97.
fn rounded(fps: f64) -> f64 {
    (fps * 100.0).round() / 100.0
}

impl V4l2 {
    /// Every (pixel format, size, rate) the camera offers of those remoted takes.
    fn native(&self) -> Vec<(u32, Format, Fract)> {
        let offered = pixel_formats(&self.fd);
        let mut out = Vec::new();
        for (pixel_format, encoding) in TAKEN {
            if !offered.contains(&pixel_format) {
                continue;
            }
            for index in 0..256 {
                let mut size = FrmSizeEnum {
                    index,
                    pixel_format,
                    ..FrmSizeEnum::default()
                };
                if ioctl(&self.fd, VIDIOC_ENUM_FRAMESIZES, &mut size).is_err() {
                    break;
                }
                // A stepwise or continuous range is offered at its largest.
                let (width, height) = if size.kind == FRMSIZE_DISCRETE {
                    (size.size[0], size.size[1])
                } else {
                    (size.size[1], size.size[4])
                };
                for interval in self.intervals(pixel_format, width, height) {
                    if let Some(fps) = fps_of(interval) {
                        out.push((
                            pixel_format,
                            Format::new(width, height, rounded(fps), encoding),
                            interval,
                        ));
                    }
                }
                if size.kind != FRMSIZE_DISCRETE {
                    break;
                }
            }
        }
        out
    }

    fn intervals(&self, pixel_format: u32, width: u32, height: u32) -> Vec<Fract> {
        let mut out = Vec::new();
        for index in 0..64 {
            let mut ival = FrmIvalEnum {
                index,
                pixel_format,
                width,
                height,
                ..FrmIvalEnum::default()
            };
            if ioctl(&self.fd, VIDIOC_ENUM_FRAMEINTERVALS, &mut ival).is_err() {
                break;
            }
            if ival.kind == FRMIVAL_DISCRETE {
                out.push(ival.interval[0]);
            } else {
                // A range: its fastest.
                out.push(ival.interval[0]);
                break;
            }
        }
        if out.is_empty() {
            // A driver that enumerates no intervals: whatever it runs at, said as 30.
            out.push(Fract {
                numerator: 1,
                denominator: 30,
            });
        }
        out
    }

    fn release(&mut self) {
        for map in self.maps.drain(..) {
            // SAFETY: a mapping made in `start` and unmapped once.
            unsafe { libc::munmap(map.at, map.length) };
        }
        let mut request = RequestBuffers {
            count: 0,
            kind: BUF_TYPE_VIDEO_CAPTURE,
            memory: MEMORY_MMAP,
            ..RequestBuffers::default()
        };
        let _ = ioctl(&self.fd, VIDIOC_REQBUFS, &mut request);
    }

    fn query(&self, id: u32) -> Option<QueryCtrl> {
        let mut query = QueryCtrl {
            id,
            ..QueryCtrl::default()
        };
        ioctl(&self.fd, VIDIOC_QUERYCTRL, &mut query)
            .ok()
            .map(|()| query)
    }

    fn get(&self, id: u32) -> Result<i64, String> {
        let mut control = V4l2Control { id, value: 0 };
        ioctl(&self.fd, VIDIOC_G_CTRL, &mut control)
            .map_err(|e| format!("reading control {id:#x}: {e}"))?;
        Ok(i64::from(control.value))
    }

    fn put(&self, id: u32, value: i64) -> Result<(), String> {
        let value = i32::try_from(value).map_err(|_| format!("{value} is out of range"))?;
        let mut control = V4l2Control { id, value };
        ioctl(&self.fd, VIDIOC_S_CTRL, &mut control).map_err(|e| e.to_string())
    }

    fn menu(&self, query: &QueryCtrl) -> Vec<MenuOption> {
        let mut options = Vec::new();
        for index in query.minimum.max(0)..=query.maximum.min(63) {
            let mut item = QueryMenu {
                id: query.id,
                index: index as u32,
                ..QueryMenu::default()
            };
            if ioctl(&self.fd, VIDIOC_QUERYMENU, &mut item).is_err() {
                continue;
            }
            let name = item.name;
            let label = if query.kind == CTRL_TYPE_INTEGER_MENU {
                i64::from_le_bytes(name[..8].try_into().expect("8 bytes")).to_string()
            } else {
                text(&name)
            };
            options.push(MenuOption {
                value: i64::from(index),
                label,
            });
        }
        options
    }

    /// Every control the camera answers QUERYCTRL for, in order, enabled and settable.
    fn queried(&self) -> Vec<QueryCtrl> {
        let mut out = Vec::new();
        let mut id = CTRL_FLAG_NEXT_CTRL;
        while let Some(query) = self.query(id) {
            id = query.id | CTRL_FLAG_NEXT_CTRL;
            let settable = query.flags
                & (CTRL_FLAG_DISABLED | CTRL_FLAG_READ_ONLY | CTRL_FLAG_WRITE_ONLY)
                == 0;
            let taken = matches!(
                query.kind,
                CTRL_TYPE_INTEGER | CTRL_TYPE_BOOLEAN | CTRL_TYPE_MENU | CTRL_TYPE_INTEGER_MENU
            );
            if settable && taken {
                out.push(query);
            }
            if out.len() > 256 {
                break;
            }
        }
        out
    }

    /// The control id's V4L2 control, and its auto partner where it has one present.
    fn find(&self, id: &str) -> Option<(QueryCtrl, Option<(QueryCtrl, Auto)>)> {
        let queried = self.queried();
        let mapped = map_controls(
            &queried
                .iter()
                .map(|q| (q.id, text(&q.name)))
                .collect::<Vec<_>>(),
        );
        let entry = mapped.into_iter().find(|m| m.id == id)?;
        let main = queried.iter().position(|q| q.id == entry.cid)?;
        let auto = entry.auto.and_then(|(cid, auto)| {
            queried
                .iter()
                .position(|q| q.id == cid)
                .map(|at| (at, auto))
        });
        let mut queried = queried;
        let auto = auto.map(|(at, kind)| (std::mem::take(&mut queried[at]), kind));
        Some((std::mem::take(&mut queried[main]), auto))
    }
}

/// How an auto partner says "the camera sets it": a boolean that is 1, or V4L2's exposure menu, where 1 is manual and
/// anything else (auto, shutter or aperture priority) is the camera's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Auto {
    Boolean,
    ExposureMenu,
}

impl Auto {
    fn on(self, value: i64) -> bool {
        match self {
            Auto::Boolean => value != 0,
            Auto::ExposureMenu => value != EXPOSURE_MANUAL,
        }
    }
}

const EXPOSURE_MANUAL: i64 = 1;
const EXPOSURE_AUTO: i64 = 0;
const EXPOSURE_APERTURE_PRIORITY: i64 = 3;

/// One V4L2 control as the contract names it: its id, its V4L2 id, its unit, and its auto partner's V4L2 id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mapped {
    pub id: String,
    pub cid: u32,
    pub unit: Option<&'static str>,
    pub auto: Option<(u32, Auto)>,
}

// <linux/v4l2-controls.h>: the user class from 0x00980900, the camera class from 0x009a0900.
const CID_BRIGHTNESS: u32 = 0x0098_0900;
const CID_CONTRAST: u32 = 0x0098_0901;
const CID_SATURATION: u32 = 0x0098_0902;
const CID_HUE: u32 = 0x0098_0903;
const CID_AUTO_WHITE_BALANCE: u32 = 0x0098_090c;
const CID_GAMMA: u32 = 0x0098_0910;
const CID_EXPOSURE: u32 = 0x0098_0911;
const CID_AUTOGAIN: u32 = 0x0098_0912;
const CID_GAIN: u32 = 0x0098_0913;
const CID_POWER_LINE_FREQUENCY: u32 = 0x0098_0918;
const CID_HUE_AUTO: u32 = 0x0098_0919;
const CID_WHITE_BALANCE_TEMPERATURE: u32 = 0x0098_091a;
const CID_SHARPNESS: u32 = 0x0098_091b;
const CID_BACKLIGHT_COMPENSATION: u32 = 0x0098_091c;
const CID_EXPOSURE_AUTO: u32 = 0x009a_0901;
const CID_EXPOSURE_ABSOLUTE: u32 = 0x009a_0902;
const CID_PAN_ABSOLUTE: u32 = 0x009a_0908;
const CID_TILT_ABSOLUTE: u32 = 0x009a_0909;
const CID_FOCUS_ABSOLUTE: u32 = 0x009a_090a;
const CID_FOCUS_AUTO: u32 = 0x009a_090c;
const CID_ZOOM_ABSOLUTE: u32 = 0x009a_090d;
const CID_IRIS_ABSOLUTE: u32 = 0x009a_0911;

/// A control the contract names: its V4L2 id, the contract's id, its unit, its auto partner.
type Named = (u32, &'static str, Option<&'static str>, Option<(u32, Auto)>);

/// The controls the contract names, by V4L2 id.
const NAMED: [Named; 17] = [
    (CID_BRIGHTNESS, "brightness", None, None),
    (CID_CONTRAST, "contrast", None, None),
    (CID_SATURATION, "saturation", None, None),
    (CID_HUE, "hue", None, Some((CID_HUE_AUTO, Auto::Boolean))),
    (CID_GAMMA, "gamma", None, None),
    (CID_GAIN, "gain", None, Some((CID_AUTOGAIN, Auto::Boolean))),
    (
        CID_WHITE_BALANCE_TEMPERATURE,
        "white-balance",
        Some("K"),
        Some((CID_AUTO_WHITE_BALANCE, Auto::Boolean)),
    ),
    (CID_SHARPNESS, "sharpness", None, None),
    (
        CID_BACKLIGHT_COMPENSATION,
        "backlight-compensation",
        None,
        None,
    ),
    (CID_POWER_LINE_FREQUENCY, "power-line-frequency", None, None),
    (
        CID_EXPOSURE_ABSOLUTE,
        "exposure",
        Some("100 µs"),
        Some((CID_EXPOSURE_AUTO, Auto::ExposureMenu)),
    ),
    (
        CID_EXPOSURE,
        "exposure",
        None,
        Some((CID_EXPOSURE_AUTO, Auto::ExposureMenu)),
    ),
    (
        CID_FOCUS_ABSOLUTE,
        "focus",
        None,
        Some((CID_FOCUS_AUTO, Auto::Boolean)),
    ),
    (CID_ZOOM_ABSOLUTE, "zoom", None, None),
    (CID_PAN_ABSOLUTE, "pan", Some("arc seconds"), None),
    (CID_TILT_ABSOLUTE, "tilt", Some("arc seconds"), None),
    (CID_IRIS_ABSOLUTE, "iris", None, None),
];

/// A name slugged as a control id (`^[a-z][a-z0-9-]{0,47}$`): a vendor's control, listed as the OS names it.
pub fn control_slug(name: &str) -> String {
    let mut slug = super::choose::slugged(name);
    if !slug.starts_with(|c: char| c.is_ascii_lowercase()) {
        slug.insert_str(0, "c-");
    }
    slug.truncate(48);
    slug.trim_end_matches('-').to_owned()
}

/// The camera's V4L2 controls (id, name) as the contract names them: those it knows by their ids, each auto partner
/// folded into the control it drives (and not listed of its own) where that control is there, the camera class's
/// absolute exposure over the user class's, and any other by its name slugged. Pure.
pub fn map_controls(controls: &[(u32, String)]) -> Vec<Mapped> {
    let present = |cid: u32| controls.iter().any(|(id, _)| *id == cid);
    let mut out: Vec<Mapped> = Vec::new();
    for (cid, name) in controls {
        let named = NAMED.iter().find(|(id, ..)| id == cid);
        let mapped = match named {
            Some((_, id, unit, auto)) => {
                if *cid == CID_EXPOSURE && present(CID_EXPOSURE_ABSOLUTE) {
                    continue;
                }
                Mapped {
                    id: (*id).to_owned(),
                    cid: *cid,
                    unit: *unit,
                    auto: auto.filter(|(partner, _)| present(*partner)),
                }
            }
            None => {
                let drives = NAMED.iter().any(|(main, _, _, auto)| {
                    auto.is_some_and(|(partner, _)| partner == *cid) && present(*main)
                });
                if drives {
                    continue;
                }
                Mapped {
                    id: control_slug(name),
                    cid: *cid,
                    unit: None,
                    auto: None,
                }
            }
        };
        if !out.iter().any(|held| held.id == mapped.id) {
            out.push(mapped);
        }
    }
    out
}

/// A power-line menu's words as the contract has them, whatever the driver calls them.
fn control_type(query: &QueryCtrl) -> ControlType {
    match query.kind {
        CTRL_TYPE_BOOLEAN => ControlType::Boolean,
        CTRL_TYPE_MENU | CTRL_TYPE_INTEGER_MENU => ControlType::Menu,
        _ => ControlType::Range,
    }
}

impl Device for V4l2 {
    fn formats(&mut self) -> Result<Formats, String> {
        let mut list: Vec<Format> = Vec::new();
        for (_, format, _) in self.native() {
            if !list.contains(&format) {
                list.push(format);
            }
        }
        let mut current = V4l2Format::default();
        let mut parm = StreamParm::default();
        let default = (ioctl(&self.fd, VIDIOC_G_FMT, &mut current).is_ok()
            && ioctl(&self.fd, VIDIOC_G_PARM, &mut parm).is_ok())
        .then(|| {
            let encoding = TAKEN.iter().find(|(f, _)| *f == current.pix.pixelformat)?.1;
            let fps = fps_of(parm.capture.timeperframe).map(rounded)?;
            Some(Format::new(
                current.pix.width,
                current.pix.height,
                fps,
                encoding,
            ))
        })
        .flatten();
        Ok(Formats { list, default })
    }

    fn controls(&mut self) -> Result<Vec<Control>, String> {
        let queried = self.queried();
        let mapped = map_controls(
            &queried
                .iter()
                .map(|q| (q.id, text(&q.name)))
                .collect::<Vec<_>>(),
        );
        let mut out = Vec::new();
        for entry in mapped {
            let Some(query) = queried.iter().find(|q| q.id == entry.cid) else {
                continue;
            };
            let Ok(value) = self.get(query.id) else {
                continue;
            };
            let kind = control_type(query);
            let (auto_capable, auto) = match entry.auto {
                Some((cid, how)) => (true, self.get(cid).map(|v| how.on(v)).unwrap_or(false)),
                None => (false, false),
            };
            out.push(Control {
                id: entry.id,
                label: text(&query.name),
                kind,
                min: i64::from(query.minimum),
                max: i64::from(query.maximum),
                step: i64::from(query.step.max(1)),
                default: i64::from(query.default_value),
                value,
                auto_capable,
                auto,
                options: (kind == ControlType::Menu).then(|| self.menu(query)),
                unit: entry.unit.map(str::to_owned),
            });
        }
        Ok(out)
    }

    fn set(&mut self, id: &str, setting: Setting) -> Result<(), String> {
        let (main, auto) = self
            .find(id)
            .ok_or_else(|| format!("this camera has no control {id:?}"))?;
        match (setting, auto) {
            (Setting::Auto, Some((partner, how))) => {
                let on = match how {
                    Auto::Boolean => 1,
                    // Aperture priority is what UVC cameras offer as "auto"; full auto where it is not.
                    Auto::ExposureMenu
                        if self
                            .menu(&partner)
                            .iter()
                            .any(|o| o.value == EXPOSURE_APERTURE_PRIORITY) =>
                    {
                        EXPOSURE_APERTURE_PRIORITY
                    }
                    Auto::ExposureMenu => EXPOSURE_AUTO,
                };
                self.put(partner.id, on)
            }
            (Setting::Auto, None) => Err(format!("{id} has no automatic mode")),
            (Setting::Value(value), auto) => {
                if let Some((partner, how)) = auto
                    && self.get(partner.id).map(|v| how.on(v)).unwrap_or(false)
                {
                    let manual = match how {
                        Auto::Boolean => 0,
                        Auto::ExposureMenu => EXPOSURE_MANUAL,
                    };
                    self.put(partner.id, manual)?;
                }
                self.put(main.id, value)
            }
        }
    }

    fn start(&mut self, format: &Format) -> Result<Format, Refused> {
        self.stop();
        let native = self.native();
        let chosen = TAKEN
            .iter()
            .filter(|(_, encoding)| *encoding == format.encoding)
            .find_map(|(pixel_format, _)| {
                native
                    .iter()
                    .find(|(f, n, _)| f == pixel_format && n.same_picture(format))
            })
            .copied()
            .ok_or_else(|| {
                Refused::Unavailable(format!(
                    "{} no longer offers {}x{} at {} fps",
                    self.path.display(),
                    format.width,
                    format.height,
                    format.fps
                ))
            })?;
        let (pixel_format, _, interval) = chosen;
        let mut asked = V4l2Format::default();
        asked.pix.width = format.width;
        asked.pix.height = format.height;
        asked.pix.pixelformat = pixel_format;
        asked.pix.field = FIELD_NONE;
        ioctl(&self.fd, VIDIOC_S_FMT, &mut asked)
            .map_err(|e| refusal(&self.path, &e, "setting the format of"))?;
        let mut parm = StreamParm::default();
        parm.capture.timeperframe = interval;
        // A driver that keeps its own rate is not an error: the frames say what it runs at.
        let _ = ioctl(&self.fd, VIDIOC_S_PARM, &mut parm);
        let mut request = RequestBuffers {
            count: 4,
            kind: BUF_TYPE_VIDEO_CAPTURE,
            memory: MEMORY_MMAP,
            ..RequestBuffers::default()
        };
        ioctl(&self.fd, VIDIOC_REQBUFS, &mut request)
            .map_err(|e| refusal(&self.path, &e, "asking buffers of"))?;
        for index in 0..request.count {
            let mut buffer = Buffer {
                index,
                kind: BUF_TYPE_VIDEO_CAPTURE,
                memory: MEMORY_MMAP,
                ..Buffer::default()
            };
            let mapped = ioctl(&self.fd, VIDIOC_QUERYBUF, &mut buffer).and_then(|()| {
                // SAFETY: the driver's buffer at the offset it gave, mapped shared for its length.
                let at = unsafe {
                    libc::mmap(
                        std::ptr::null_mut(),
                        buffer.length as usize,
                        libc::PROT_READ | libc::PROT_WRITE,
                        libc::MAP_SHARED,
                        self.fd.as_raw_fd(),
                        buffer.offset as libc::off_t,
                    )
                };
                if at == libc::MAP_FAILED {
                    return Err(std::io::Error::last_os_error());
                }
                self.maps.push(Map {
                    at,
                    length: buffer.length as usize,
                });
                ioctl(&self.fd, VIDIOC_QBUF, &mut buffer)
            });
            if let Err(e) = mapped {
                self.release();
                return Err(refusal(&self.path, &e, "mapping buffers of"));
            }
        }
        let mut kind = BUF_TYPE_VIDEO_CAPTURE as i32;
        if let Err(e) = ioctl(&self.fd, VIDIOC_STREAMON, &mut kind) {
            self.release();
            return Err(refusal(&self.path, &e, "starting"));
        }
        self.streaming = true;
        self.capturing = Some(Capturing {
            pixel_format: asked.pix.pixelformat,
            width: asked.pix.width,
            height: asked.pix.height,
            bytes_per_line: asked.pix.bytesperline as usize,
        });
        let mut now = StreamParm::default();
        let fps = (ioctl(&self.fd, VIDIOC_G_PARM, &mut now).is_ok())
            .then(|| fps_of(now.capture.timeperframe).map(rounded))
            .flatten()
            .unwrap_or(format.fps);
        Ok(Format::new(
            asked.pix.width,
            asked.pix.height,
            fps,
            format.encoding,
        ))
    }

    fn read(&mut self) -> Result<Option<Shot>, Refused> {
        let Some(capturing) = &self.capturing else {
            return Err(Refused::Unavailable("the camera is not started".into()));
        };
        let mut poll = libc::pollfd {
            fd: self.fd.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: one pollfd of our own.
        let ready = unsafe { libc::poll(&mut poll, 1, 1000) };
        if ready == 0 {
            return Ok(None);
        }
        if ready < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                return Ok(None);
            }
            return Err(refusal(&self.path, &error, "waiting on"));
        }
        if poll.revents & (libc::POLLERR | libc::POLLHUP) != 0 {
            return Err(Refused::NoSuch(format!(
                "{} went away (unplugged?)",
                self.path.display()
            )));
        }
        let mut buffer = Buffer {
            kind: BUF_TYPE_VIDEO_CAPTURE,
            memory: MEMORY_MMAP,
            ..Buffer::default()
        };
        if let Err(error) = ioctl(&self.fd, VIDIOC_DQBUF, &mut buffer) {
            if error.raw_os_error() == Some(libc::EAGAIN) {
                return Ok(None);
            }
            return Err(refusal(&self.path, &error, "reading"));
        }
        let mono = if buffer.flags & BUF_FLAG_TIMESTAMP_MASK == BUF_FLAG_TIMESTAMP_MONOTONIC {
            buffer.timestamp.sec as u64 * 1_000_000_000 + buffer.timestamp.usec as u64 * 1_000
        } else {
            mono_ns()
        };
        let image = self.maps.get(buffer.index as usize).and_then(|map| {
            if buffer.flags & BUF_FLAG_ERROR != 0 {
                return None;
            }
            let used = (buffer.bytesused as usize).min(map.length);
            // SAFETY: the driver filled `used` bytes of this mapping, which is ours until it is queued again.
            let bytes = unsafe { std::slice::from_raw_parts(map.at as *const u8, used) }.to_vec();
            let (width, height, stride) =
                (capturing.width, capturing.height, capturing.bytes_per_line);
            Some(match capturing.pixel_format {
                MJPG | JPEG => Image::Jpeg(bytes),
                YUYV => Image::Yuy2 {
                    width,
                    height,
                    stride: stride.max(width as usize * 2),
                    data: bytes,
                },
                NV12 => Image::Nv12 {
                    width,
                    height,
                    stride: stride.max(width as usize),
                    data: bytes,
                },
                _ => Image::Gray {
                    width,
                    height,
                    stride: stride.max(width as usize),
                    data: bytes,
                },
            })
        });
        ioctl(&self.fd, VIDIOC_QBUF, &mut buffer)
            .map_err(|e| refusal(&self.path, &e, "requeueing a buffer of"))?;
        Ok(image.map(|image| Shot {
            mono_ns: mono,
            image,
        }))
    }

    fn stop(&mut self) {
        if self.streaming {
            let mut kind = BUF_TYPE_VIDEO_CAPTURE as i32;
            let _ = ioctl(&self.fd, VIDIOC_STREAMOFF, &mut kind);
            self.streaming = false;
        }
        if !self.maps.is_empty() {
            self.release();
        }
        self.capturing = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ioctl_numbers_are_videodev2s_on_a_64_bit_linux() {
        assert_eq!(VIDIOC_QUERYCAP, 0x8068_5600);
        assert_eq!(VIDIOC_ENUM_FMT, 0xc040_5602);
        assert_eq!(VIDIOC_G_FMT, 0xc0d0_5604);
        assert_eq!(VIDIOC_S_FMT, 0xc0d0_5605);
        assert_eq!(VIDIOC_REQBUFS, 0xc014_5608);
        assert_eq!(VIDIOC_QUERYBUF, 0xc058_5609);
        assert_eq!(VIDIOC_QBUF, 0xc058_560f);
        assert_eq!(VIDIOC_DQBUF, 0xc058_5611);
        assert_eq!(VIDIOC_STREAMON, 0x4004_5612);
        assert_eq!(VIDIOC_STREAMOFF, 0x4004_5613);
        assert_eq!(VIDIOC_G_PARM, 0xc0cc_5615);
        assert_eq!(VIDIOC_S_PARM, 0xc0cc_5616);
        assert_eq!(VIDIOC_G_CTRL, 0xc008_561b);
        assert_eq!(VIDIOC_S_CTRL, 0xc008_561c);
        assert_eq!(VIDIOC_QUERYCTRL, 0xc044_5624);
        assert_eq!(VIDIOC_QUERYMENU, 0xc02c_5625);
        assert_eq!(VIDIOC_ENUM_FRAMESIZES, 0xc02c_564a);
        assert_eq!(VIDIOC_ENUM_FRAMEINTERVALS, 0xc034_564b);
        assert_eq!(MJPG, 0x4750_4a4d);
        assert_eq!(YUYV, 0x5659_5559);
    }

    #[test]
    fn a_uvc_cameras_controls_are_named_as_the_contract_has_them_with_auto_folded_in() {
        // What a C920 says, in QUERYCTRL's order.
        let controls: Vec<(u32, String)> = [
            (CID_BRIGHTNESS, "Brightness"),
            (CID_CONTRAST, "Contrast"),
            (CID_SATURATION, "Saturation"),
            (CID_AUTO_WHITE_BALANCE, "White Balance, Automatic"),
            (CID_GAIN, "Gain"),
            (CID_POWER_LINE_FREQUENCY, "Power Line Frequency"),
            (CID_WHITE_BALANCE_TEMPERATURE, "White Balance Temperature"),
            (CID_SHARPNESS, "Sharpness"),
            (CID_BACKLIGHT_COMPENSATION, "Backlight Compensation"),
            (CID_EXPOSURE_AUTO, "Auto Exposure"),
            (CID_EXPOSURE_ABSOLUTE, "Exposure Time, Absolute"),
            (0x009a_0903, "Exposure, Dynamic Framerate"),
            (CID_PAN_ABSOLUTE, "Pan, Absolute"),
            (CID_TILT_ABSOLUTE, "Tilt, Absolute"),
            (CID_FOCUS_ABSOLUTE, "Focus, Absolute"),
            (CID_FOCUS_AUTO, "Focus, Automatic Continuous"),
            (CID_ZOOM_ABSOLUTE, "Zoom, Absolute"),
            (0x0a04_6d01, "LED1 Mode"),
        ]
        .into_iter()
        .map(|(id, name)| (id, name.to_owned()))
        .collect();
        let mapped = map_controls(&controls);
        let ids: Vec<&str> = mapped.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "brightness",
                "contrast",
                "saturation",
                "gain",
                "power-line-frequency",
                "white-balance",
                "sharpness",
                "backlight-compensation",
                "exposure",
                "exposure-dynamic-framerate",
                "pan",
                "tilt",
                "focus",
                "zoom",
                "led1-mode",
            ]
        );
        let by = |id: &str| mapped.iter().find(|m| m.id == id).unwrap();
        assert_eq!(
            by("exposure").auto,
            Some((CID_EXPOSURE_AUTO, Auto::ExposureMenu))
        );
        assert_eq!(by("focus").auto, Some((CID_FOCUS_AUTO, Auto::Boolean)));
        assert_eq!(
            by("white-balance").auto,
            Some((CID_AUTO_WHITE_BALANCE, Auto::Boolean))
        );
        assert_eq!(by("gain").auto, None, "no autogain on this camera");
        assert_eq!(by("pan").unit, Some("arc seconds"));
        // An auto control whose control is absent is listed of its own; the user class's exposure gives way to the
        // camera class's absolute one.
        let lone = map_controls(&[
            (CID_AUTO_WHITE_BALANCE, "White Balance, Automatic".into()),
            (CID_EXPOSURE, "Exposure".into()),
            (CID_EXPOSURE_ABSOLUTE, "Exposure Time, Absolute".into()),
        ]);
        let ids: Vec<(&str, u32)> = lone.iter().map(|m| (m.id.as_str(), m.cid)).collect();
        assert_eq!(
            ids,
            [
                ("white-balance-automatic", CID_AUTO_WHITE_BALANCE),
                ("exposure", CID_EXPOSURE_ABSOLUTE)
            ]
        );
        assert!(Auto::ExposureMenu.on(3) && !Auto::ExposureMenu.on(1));
        assert_eq!(control_slug("3D Noise Reduction"), "c-3d-noise-reduction");
    }

    #[test]
    fn grey_alone_is_an_infrared_camera() {
        assert_eq!(kind_of(&[GREY]), Kind::Infrared);
        assert_eq!(kind_of(&[MJPG, YUYV]), Kind::Color);
        assert_eq!(kind_of(&[GREY, YUYV]), Kind::Color);
        assert_eq!(kind_of(&[]), Kind::Color);
        assert_eq!(rounded(30000.0 / 1001.0), 29.97);
    }

    #[test]
    fn listing_without_cameras_lists_none_and_an_unknown_id_is_not_found() {
        // Wherever this runs with no /dev/video*: an empty list, and a 404 rather than a panic.
        if nodes().is_empty() {
            assert!(Linux.list().is_empty());
            assert!(matches!(
                Linux.open("webcam-000000"),
                Err(Refused::NoSuch(_))
            ));
        }
    }
}
