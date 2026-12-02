//! Windows' cameras through Media Foundation. The video capture sources `MFEnumDeviceSources` lists, as webcams
//! (`KSCATEGORY_VIDEO_CAMERA`, the default) and as sensor cameras (`KSCATEGORY_SENSOR_CAMERA`: Windows Hello's infrared
//! one), each named by its friendly name and identified by its symbolic link. A camera is captured by a synchronous
//! `IMFSourceReader` on its media source, set to one of its native media types: MJPG passed on as the camera made it,
//! YUY2, NV12 or L8 (an infrared camera's grey) encoded to JPEG here. Its controls are the media source's own
//! `IAMVideoProcAmp` and `IAMCameraControl` ([`super::names`] maps them to the contract's ids).
//!
//! The camera privacy setting (CapabilityAccessManager's ConsentStore `webcam`, the computer's, the user's and desktop
//! apps') lists every camera unavailable, saying which switch is off; Windows refusing the camera anyway
//! (`E_ACCESSDENIED`) is a 503 with the same words. Another program holding the camera without sharing it (Windows'
//! frame server shares most) is a 409.

use std::ffi::c_void;
use std::sync::OnceLock;

use windows::Win32::Foundation::{E_ACCESSDENIED, ERROR_SUCCESS};
use windows::Win32::Media::DirectShow::{IAMCameraControl, IAMVideoProcAmp};
use windows::Win32::Media::KernelStreaming::KSCATEGORY_SENSOR_CAMERA;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{
    COINIT_MULTITHREADED, CoIncrementMTAUsage, CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW,
};
use windows::core::{GUID, HRESULT, HSTRING, Interface, PWSTR};

use super::choose::camera_id;
use super::names::{
    Interface as Which, Layout, WINDOWS_CONTROLS, consent_reason, power_line_options, subtype,
    windows_control, windows_control_type, windows_device_path, windows_kind,
};
use super::platform::{
    Cameras, Control, ControlType, Device, Facing, Format, Formats, Image, Listed, Refused,
    Setting, Shot,
};
use crate::audio::clock::mono_ns;

pub struct Windows;

// The DirectShow flags both control interfaces share.
const FLAGS_AUTO: i32 = 1;
const FLAGS_MANUAL: i32 = 2;

const FIRST_VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

/// Media Foundation started, and the process's multithreaded apartment held open, once for the process: every MF object
/// here is free-threaded, made on a blocking thread and used on a capture thread.
fn started() -> Result<(), String> {
    static STARTED: OnceLock<Result<(), String>> = OnceLock::new();
    STARTED
        .get_or_init(|| {
            // SAFETY: process-wide, never undone (the process ends first).
            unsafe {
                CoIncrementMTAUsage().map_err(|e| format!("CoIncrementMTAUsage: {e}"))?;
                MFStartup(MF_VERSION, MFSTARTUP_FULL).map_err(|e| format!("MFStartup: {e}"))
            }
        })
        .clone()
}

/// COM on the calling thread for one call, in the multithreaded apartment, left again on drop.
struct Com(bool);

impl Com {
    fn join() -> Com {
        // SAFETY: undone by Drop exactly when it succeeded.
        Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: balances the CoInitializeEx that succeeded in `join`.
            unsafe { CoUninitialize() };
        }
    }
}

/// One `REG_SZ` value, or None where it is not there.
fn registry_text(root: HKEY, key: &str, value: &str) -> Option<String> {
    let (key, value) = (HSTRING::from(key), HSTRING::from(value));
    let mut buffer = [0_u16; 64];
    let mut size = (buffer.len() * 2) as u32;
    // SAFETY: a buffer of `size` bytes of our own for the value.
    let status = unsafe {
        RegGetValueW(
            root,
            &key,
            &value,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let chars = (size as usize / 2).min(buffer.len());
    let text = String::from_utf16_lossy(&buffer[..chars]);
    Some(text.trim_end_matches('\0').to_owned())
}

/// Why the camera privacy setting leaves remoted no camera, if it does.
fn consent() -> Option<String> {
    const STORE: &str =
        r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam";
    consent_reason(
        registry_text(HKEY_LOCAL_MACHINE, STORE, "Value").as_deref(),
        registry_text(HKEY_CURRENT_USER, STORE, "Value").as_deref(),
        registry_text(HKEY_CURRENT_USER, &format!(r"{STORE}\NonPackaged"), "Value").as_deref(),
    )
}

/// An HRESULT as the route answers it.
fn refused(error: &windows::core::Error, doing: &str, label: &str) -> Refused {
    let code = error.code();
    // HRESULT_FROM_WIN32 of ERROR_SHARING_VIOLATION, ERROR_BUSY, ERROR_NOT_FOUND, ERROR_DEVICE_NOT_CONNECTED, and
    // ERROR_GEN_FAILURE (a camera unplugged mid-read).
    let win32 = |code: u32| HRESULT((0x8007_0000 | code) as i32);
    if code == E_ACCESSDENIED {
        Refused::Unavailable(format!(
            "Windows refused {label}: {}",
            consent().unwrap_or_else(|| {
                "camera access may be off for desktop apps (Settings > Privacy & security > Camera)".into()
            })
        ))
    } else if code == MF_E_VIDEO_RECORDING_DEVICE_PREEMPTED
        || code == MF_E_HW_MFT_FAILED_START_STREAMING
        || code == win32(32)
        || code == win32(170)
    {
        Refused::Busy(format!(
            "{label} is in use by another program that will not share it ({error})"
        ))
    } else if code == MF_E_VIDEO_RECORDING_DEVICE_INVALIDATED
        || code == win32(1168)
        || code == win32(1167)
        || code == win32(31)
    {
        Refused::NoSuch(format!("{label} went away (unplugged?) ({error})"))
    } else {
        Refused::Unavailable(format!("{doing} {label} failed: {error}"))
    }
}

/// One camera as Media Foundation lists it.
struct Found {
    listed: Listed,
    activate: IMFActivate,
}

/// The camera sources of one category (the default, webcams, when None).
fn enumerate(category: Option<&GUID>) -> Vec<IMFActivate> {
    // SAFETY: an attribute store and the array MF allocates, freed here once each pointer is taken.
    unsafe {
        let mut attributes = None;
        if MFCreateAttributes(&mut attributes, 2).is_err() {
            return Vec::new();
        }
        let Some(attributes) = attributes else {
            return Vec::new();
        };
        if attributes
            .SetGUID(
                &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
                &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
            )
            .is_err()
        {
            return Vec::new();
        }
        if let Some(category) = category
            && attributes
                .SetGUID(
                    &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_CATEGORY,
                    category,
                )
                .is_err()
        {
            return Vec::new();
        }
        let mut array: *mut Option<IMFActivate> = std::ptr::null_mut();
        let mut count = 0_u32;
        if let Err(e) = MFEnumDeviceSources(&attributes, &mut array, &mut count) {
            log::debug!("camera: MFEnumDeviceSources: {e}");
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count as usize);
        if !array.is_null() {
            for at in 0..count as usize {
                if let Some(activate) = (*array.add(at)).take() {
                    out.push(activate);
                }
            }
            CoTaskMemFree(Some(array as *const c_void));
        }
        out
    }
}

fn text(attributes: &IMFAttributes, key: &GUID) -> Option<String> {
    let mut value = PWSTR::null();
    let mut len = 0_u32;
    // SAFETY: MF allocates the string; it is copied and freed here.
    unsafe {
        attributes
            .GetAllocatedString(key, &mut value, &mut len)
            .ok()?;
        let text = value.to_string().ok();
        CoTaskMemFree(Some(value.0 as *const c_void));
        text
    }
}

/// Every camera, webcams first then sensor cameras, one entry per device however many categories list it.
fn found() -> Vec<Found> {
    if started().is_err() {
        return Vec::new();
    }
    let denied = consent();
    let mut out: Vec<(String, Found)> = Vec::new();
    for (category, sensor) in [(None, false), (Some(&KSCATEGORY_SENSOR_CAMERA), true)] {
        for activate in enumerate(category) {
            let Ok(attributes) = activate.cast::<IMFAttributes>() else {
                continue;
            };
            let label = text(&attributes, &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME)
                .unwrap_or_else(|| "Camera".into());
            let link = text(
                &attributes,
                &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK,
            )
            .unwrap_or_default();
            let device = windows_device_path(&link);
            if out.iter().any(|(held, _)| *held == device) {
                continue;
            }
            let listed = Listed {
                id: camera_id(&label, &device),
                kind: windows_kind(&label, sensor),
                label,
                facing: Facing::Unknown,
                available: denied.is_none(),
                reason: denied.clone(),
            };
            out.push((device, Found { listed, activate }));
        }
    }
    out.into_iter().map(|(_, found)| found).collect()
}

impl Cameras for Windows {
    fn backend(&self) -> bool {
        true
    }

    fn list(&self) -> Vec<Listed> {
        let _com = Com::join();
        found().into_iter().map(|found| found.listed).collect()
    }

    fn open(&self, id: &str) -> Result<Box<dyn Device>, Refused> {
        let _com = Com::join();
        started().map_err(Refused::Unavailable)?;
        let Some(found) = found().into_iter().find(|found| found.listed.id == id) else {
            return Err(Refused::NoSuch(format!(
                "this computer has no camera {id} now (unplugged?)"
            )));
        };
        if let Some(reason) = found.listed.reason {
            return Err(Refused::Unavailable(reason));
        }
        Ok(Box::new(Mf {
            activate: found.activate,
            label: found.listed.label,
            source: None,
            reader: None,
            capturing: None,
            anchor: None,
        }))
    }
}

/// A native media type remoted takes: its format, its layout, and its subtype's place in the order of preference.
struct Native {
    format: Format,
    layout: Layout,
    rank: u8,
    width: u32,
    height: u32,
}

fn native(media_type: &IMFMediaType) -> Option<Native> {
    // SAFETY: attribute reads on a media type MF handed over.
    unsafe {
        let subtype_guid = media_type.GetGUID(&MF_MT_SUBTYPE).ok()?;
        let (encoding, layout, rank) = subtype(subtype_guid.data1)?;
        // A FOURCC subtype is the FOURCC then this base: anything else with the same first field is not one.
        if subtype_guid.data2 != 0x0000 || subtype_guid.data3 != 0x0010 {
            return None;
        }
        let size = media_type.GetUINT64(&MF_MT_FRAME_SIZE).ok()?;
        let rate = media_type.GetUINT64(&MF_MT_FRAME_RATE).ok()?;
        let (width, height) = ((size >> 32) as u32, size as u32);
        let (numerator, denominator) = ((rate >> 32) as u32, rate as u32);
        if width == 0 || height == 0 || numerator == 0 || denominator == 0 {
            return None;
        }
        let fps = (f64::from(numerator) / f64::from(denominator) * 100.0).round() / 100.0;
        Some(Native {
            format: Format::new(width, height, fps, encoding),
            layout,
            rank,
            width,
            height,
        })
    }
}

/// One control as `GetRange` and `Get` answer it: its range, default and capabilities, its value and flags now.
struct Reading {
    min: i32,
    max: i32,
    step: i32,
    default: i32,
    caps: i32,
    value: i32,
    flags: i32,
}

/// What a running capture captures: its layout and size, and the stride a raw frame's rows have when MF says.
struct Capturing {
    layout: Layout,
    width: u32,
    height: u32,
}

struct Mf {
    activate: IMFActivate,
    label: String,
    source: Option<IMFMediaSource>,
    reader: Option<IMFSourceReader>,
    capturing: Option<Capturing>,
    /// A sample time (100 ns) and the monotonic clock read for it: MF's capture clock lined up with ours.
    anchor: Option<(i64, u64)>,
}

// SAFETY: Media Foundation's capture objects are free-threaded (the process's MTA is held open in `started`), and the
// device is used by one thread at a time: the capture thread, or the blocking thread of one control call.
unsafe impl Send for Mf {}

impl Drop for Mf {
    fn drop(&mut self) {
        let _com = Com::join();
        self.release();
    }
}

impl Mf {
    fn source(&mut self) -> Result<IMFMediaSource, Refused> {
        if let Some(source) = &self.source {
            return Ok(source.clone());
        }
        // SAFETY: activating the camera's media source; shut down in `release`.
        let source: IMFMediaSource = unsafe { self.activate.ActivateObject() }
            .map_err(|e| refused(&e, "opening", &self.label))?;
        self.source = Some(source.clone());
        Ok(source)
    }

    /// The reader and the source let go of, the source shut down: the light off, and the next use activates afresh.
    fn release(&mut self) {
        self.reader = None;
        self.capturing = None;
        self.anchor = None;
        if let Some(source) = self.source.take() {
            // SAFETY: a source of ours, shut down once.
            let _ = unsafe { source.Shutdown() };
            let _ = unsafe { self.activate.ShutdownObject() };
        }
    }

    /// The native media types of the first video stream, from the source's presentation descriptor (no reader, no
    /// capture), and the current one.
    fn natives(&mut self) -> Result<(Vec<Native>, Option<Native>), Refused> {
        let source = self.source()?;
        let failed = |e: windows::core::Error| refused(&e, "reading the formats of", &self.label);
        // SAFETY: descriptor and handler reads on a source of ours.
        unsafe {
            let descriptor = source.CreatePresentationDescriptor().map_err(failed)?;
            let streams = descriptor.GetStreamDescriptorCount().map_err(failed)?;
            for index in 0..streams {
                let mut selected = windows::core::BOOL::default();
                let mut stream = None;
                descriptor
                    .GetStreamDescriptorByIndex(index, &mut selected, &mut stream)
                    .map_err(failed)?;
                let Some(stream) = stream else { continue };
                let handler = stream.GetMediaTypeHandler().map_err(failed)?;
                if handler.GetMajorType().ok() != Some(MFMediaType_Video) {
                    continue;
                }
                let count = handler.GetMediaTypeCount().map_err(failed)?;
                let list = (0..count)
                    .filter_map(|at| handler.GetMediaTypeByIndex(at).ok())
                    .filter_map(|media_type| native(&media_type))
                    .collect();
                let current = handler
                    .GetCurrentMediaType()
                    .ok()
                    .and_then(|media_type| native(&media_type));
                return Ok((list, current));
            }
        }
        Ok((Vec::new(), None))
    }

    fn proc_amp(&mut self) -> Option<IAMVideoProcAmp> {
        self.source().ok()?.cast().ok()
    }

    fn camera_control(&mut self) -> Option<IAMCameraControl> {
        self.source().ok()?.cast().ok()
    }

    /// A control's range and state, where the camera has it.
    fn read_control(&mut self, which: Which, property: i32) -> Option<Reading> {
        let (mut min, mut max, mut step, mut default, mut caps) = (0, 0, 0, 0, 0);
        let (mut value, mut flags) = (0, 0);
        // SAFETY: out-parameters of our own.
        unsafe {
            match which {
                Which::ProcAmp => {
                    let amp = self.proc_amp()?;
                    amp.GetRange(
                        property,
                        &mut min,
                        &mut max,
                        &mut step,
                        &mut default,
                        &mut caps,
                    )
                    .ok()?;
                    amp.Get(property, &mut value, &mut flags).ok()?;
                }
                Which::CameraControl => {
                    let control = self.camera_control()?;
                    control
                        .GetRange(
                            property,
                            &mut min,
                            &mut max,
                            &mut step,
                            &mut default,
                            &mut caps,
                        )
                        .ok()?;
                    control.Get(property, &mut value, &mut flags).ok()?;
                }
            }
        }
        Some(Reading {
            min,
            max,
            step,
            default,
            caps,
            value,
            flags,
        })
    }

    /// The frame's bytes, copied out of the sample with its rows packed at a stride of their own.
    fn image(&self, sample: &IMFSample) -> Result<Option<Image>, Refused> {
        let Some(capturing) = &self.capturing else {
            return Ok(None);
        };
        let failed = |e: windows::core::Error| refused(&e, "reading a frame of", &self.label);
        // SAFETY: the sample's buffer, locked for the copy and unlocked after.
        unsafe {
            let buffer = sample.ConvertToContiguousBuffer().map_err(failed)?;
            if capturing.layout == Layout::Jpeg {
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut length = 0_u32;
                buffer
                    .Lock(&mut data, None, Some(&mut length))
                    .map_err(failed)?;
                let bytes = std::slice::from_raw_parts(data, length as usize).to_vec();
                let _ = buffer.Unlock();
                return Ok(Some(Image::Jpeg(bytes)));
            }
            let (width, height) = (capturing.width, capturing.height);
            let (row_bytes, rows) = match capturing.layout {
                Layout::Yuy2 => (width as usize * 2, height as usize),
                Layout::Nv12 => (
                    width as usize,
                    height as usize + (height as usize).div_ceil(2),
                ),
                _ => (width as usize, height as usize),
            };
            let mut data = vec![0_u8; row_bytes * rows];
            if let Ok(two_d) = buffer.cast::<IMF2DBuffer>() {
                let mut scan0: *mut u8 = std::ptr::null_mut();
                let mut pitch = 0_i32;
                two_d.Lock2D(&mut scan0, &mut pitch).map_err(failed)?;
                if (pitch.unsigned_abs() as usize) < row_bytes {
                    let _ = two_d.Unlock2D();
                    return Err(Refused::Unavailable(format!(
                        "a frame of {} with a pitch of {pitch}",
                        self.label
                    )));
                }
                for row in 0..rows {
                    let from = scan0.offset(row as isize * pitch as isize);
                    std::ptr::copy_nonoverlapping(
                        from,
                        data[row * row_bytes..].as_mut_ptr(),
                        row_bytes,
                    );
                }
                let _ = two_d.Unlock2D();
            } else {
                let mut bytes: *mut u8 = std::ptr::null_mut();
                let mut length = 0_u32;
                buffer
                    .Lock(&mut bytes, None, Some(&mut length))
                    .map_err(failed)?;
                let have = (length as usize).min(data.len());
                std::ptr::copy_nonoverlapping(bytes, data.as_mut_ptr(), have);
                let _ = buffer.Unlock();
                if have < data.len() {
                    return Ok(None);
                }
            }
            Ok(Some(match capturing.layout {
                Layout::Yuy2 => Image::Yuy2 {
                    width,
                    height,
                    stride: row_bytes,
                    data,
                },
                Layout::Nv12 => Image::Nv12 {
                    width,
                    height,
                    stride: row_bytes,
                    data,
                },
                _ => Image::Gray {
                    width,
                    height,
                    stride: row_bytes,
                    data,
                },
            }))
        }
    }

    /// A sample's time (100 ns, MF's capture clock) on the monotonic clock: lined up once, and again when the two
    /// drift apart (a pause in the camera, a clock MF restarted).
    fn stamp(&mut self, sample_time: i64) -> u64 {
        let now = mono_ns();
        let at = self.anchor.map(|(time, mono)| {
            mono.saturating_add_signed((sample_time - time).saturating_mul(100))
        });
        match at {
            Some(at) if at <= now + 5_000_000 && now - at.min(now) < 250_000_000 => at,
            _ => {
                self.anchor = Some((sample_time, now));
                now
            }
        }
    }
}

impl Device for Mf {
    fn formats(&mut self) -> Result<Formats, String> {
        let _com = Com::join();
        let (natives, current) = self.natives().map_err(|e| e.words().to_owned())?;
        let mut list: Vec<Format> = Vec::new();
        for native in natives {
            if !list.contains(&native.format) {
                list.push(native.format);
            }
        }
        Ok(Formats {
            list,
            default: current.map(|native| native.format),
        })
    }

    fn controls(&mut self) -> Result<Vec<Control>, String> {
        let _com = Com::join();
        self.source().map_err(|e| e.words().to_owned())?;
        let mut out = Vec::new();
        for known in &WINDOWS_CONTROLS {
            let Some(Reading {
                min,
                max,
                step,
                default,
                caps,
                value,
                flags,
            }) = self.read_control(known.interface, known.property)
            else {
                continue;
            };
            if min > max {
                continue;
            }
            let (min, max) = (i64::from(min), i64::from(max));
            let kind = windows_control_type(known.id, min, max);
            out.push(Control {
                id: known.id.to_owned(),
                label: known.label.to_owned(),
                kind,
                min,
                max,
                step: i64::from(step.max(1)),
                default: i64::from(default),
                value: i64::from(value),
                auto_capable: caps & FLAGS_AUTO != 0,
                auto: flags & FLAGS_AUTO != 0,
                options: (kind == ControlType::Menu).then(|| power_line_options(min, max)),
                unit: known.unit.map(str::to_owned),
            });
        }
        Ok(out)
    }

    fn set(&mut self, id: &str, setting: Setting) -> Result<(), String> {
        let _com = Com::join();
        let known =
            windows_control(id).ok_or_else(|| format!("this camera has no control {id:?}"))?;
        let current = self
            .read_control(known.interface, known.property)
            .ok_or_else(|| format!("this camera has no control {id:?}"))?
            .value;
        let (value, flags) = match setting {
            Setting::Auto => (current, FLAGS_AUTO),
            Setting::Value(value) => (
                i32::try_from(value).map_err(|_| format!("{value} is out of range"))?,
                FLAGS_MANUAL,
            ),
        };
        // SAFETY: a property set on an interface of our source.
        let result = unsafe {
            match known.interface {
                Which::ProcAmp => {
                    self.proc_amp()
                        .ok_or("no IAMVideoProcAmp")?
                        .Set(known.property, value, flags)
                }
                Which::CameraControl => self.camera_control().ok_or("no IAMCameraControl")?.Set(
                    known.property,
                    value,
                    flags,
                ),
            }
        };
        result.map_err(|e| e.to_string())
    }

    fn start(&mut self, format: &Format) -> Result<Format, Refused> {
        let _com = Com::join();
        self.reader = None;
        let source = self.source()?;
        let failed = |e: windows::core::Error| refused(&e, "starting", &self.label);
        // SAFETY: a reader of our own on our source, set to one of its native types.
        unsafe {
            let mut attributes = None;
            MFCreateAttributes(&mut attributes, 1).map_err(failed)?;
            let attributes =
                attributes.ok_or_else(|| Refused::Unavailable("no attribute store".into()))?;
            attributes
                .SetUINT32(&MF_READWRITE_DISABLE_CONVERTERS, 1)
                .map_err(failed)?;
            let reader =
                MFCreateSourceReaderFromMediaSource(&source, &attributes).map_err(failed)?;
            let mut best: Option<(IMFMediaType, Native)> = None;
            for at in 0.. {
                let media_type = match reader.GetNativeMediaType(FIRST_VIDEO, at) {
                    Ok(media_type) => media_type,
                    Err(e) if e.code() == MF_E_NO_MORE_TYPES => break,
                    Err(e) => return Err(failed(e)),
                };
                let Some(found) = native(&media_type) else {
                    continue;
                };
                if found.format.encoding != format.encoding || !found.format.same_picture(format) {
                    continue;
                }
                if best.as_ref().is_none_or(|(_, held)| found.rank < held.rank) {
                    best = Some((media_type, found));
                }
            }
            let Some((media_type, found)) = best else {
                return Err(Refused::Unavailable(format!(
                    "{} no longer offers {}x{} at {} fps",
                    self.label, format.width, format.height, format.fps
                )));
            };
            reader
                .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
                .map_err(failed)?;
            reader
                .SetStreamSelection(FIRST_VIDEO, true)
                .map_err(failed)?;
            reader
                .SetCurrentMediaType(FIRST_VIDEO, None, &media_type)
                .map_err(failed)?;
            self.capturing = Some(Capturing {
                layout: found.layout,
                width: found.width,
                height: found.height,
            });
            self.anchor = None;
            self.reader = Some(reader);
            Ok(found.format)
        }
    }

    fn read(&mut self) -> Result<Option<Shot>, Refused> {
        let _com = Com::join();
        let Some(reader) = self.reader.clone() else {
            return Err(Refused::Unavailable("the camera is not started".into()));
        };
        let (mut index, mut flags, mut time) = (0_u32, 0_u32, 0_i64);
        let mut sample: Option<IMFSample> = None;
        // SAFETY: out-parameters of our own; a synchronous read returns once a frame, a tick or an error came.
        let read = unsafe {
            reader.ReadSample(
                FIRST_VIDEO,
                0,
                Some(&mut index),
                Some(&mut flags),
                Some(&mut time),
                Some(&mut sample),
            )
        };
        if let Err(e) = read {
            return Err(refused(&e, "reading", &self.label));
        }
        let flags = flags as i32;
        if flags & MF_SOURCE_READERF_ERROR.0 != 0 {
            return Err(Refused::Unavailable(format!(
                "{} reported a capture error",
                self.label
            )));
        }
        if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 != 0 {
            return Err(Refused::NoSuch(format!(
                "{} stopped sending frames",
                self.label
            )));
        }
        if flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 != 0
            && let Some(capturing) = self.capturing.as_mut()
            // SAFETY: a read of the reader's current type.
            && let Ok(now) = unsafe { reader.GetCurrentMediaType(FIRST_VIDEO) }
            && let Some(now) = native(&now)
        {
            capturing.width = now.width;
            capturing.height = now.height;
        }
        let Some(sample) = sample else {
            return Ok(None);
        };
        let at = self.stamp(time);
        Ok(self
            .image(&sample)?
            .map(|image| Shot { mono_ns: at, image }))
    }

    fn stop(&mut self) {
        let _com = Com::join();
        self.release();
    }
}
