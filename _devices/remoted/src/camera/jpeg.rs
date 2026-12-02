//! Every frame on the wire is one whole baseline JPEG that decodes alone. A camera's own MJPEG is passed on as it came,
//! except that many UVC cameras leave out the Huffman tables (Motion-JPEG's AVI1 habit, every decoder of a webcam assuming
//! the standard ones): those get the standard tables (JPEG's Annex K) put back before the scan. Raw frames (YUY2, NV12,
//! an infrared camera's grey) are encoded here with jpeg-encoder, at the reader's quality, row by row straight from the
//! camera's planes.

use jpeg_encoder::{Encoder, ImageBuffer, JpegColorType, SamplingFactor};

use super::platform::Image;

/// The image as JPEG: the camera's own with its tables made whole, or one encoded at `quality` (1 to 100).
pub fn encode(image: &Image, quality: u8) -> Result<Vec<u8>, String> {
    match image {
        Image::Jpeg(jpeg) => with_huffman(jpeg),
        Image::Yuy2 {
            width,
            height,
            stride,
            data,
        } => {
            let rows = Rows::new(*width, *height, *stride, data, 2)?;
            compress(Yuy2(rows), quality, SamplingFactor::R_4_2_2)
        }
        Image::Nv12 {
            width,
            height,
            stride,
            data,
        } => {
            let rows = Rows::new(*width, *height, *stride, data, 1)?;
            // The chroma plane: half the rows, after the luma's.
            let chroma = rows.stride * rows.height as usize;
            let need = chroma + rows.stride * (rows.height as usize).div_ceil(2);
            if data.len() < need {
                return Err(format!(
                    "an NV12 frame of {} bytes, short of {need}",
                    data.len()
                ));
            }
            compress(Nv12 { rows, chroma }, quality, SamplingFactor::R_4_2_0)
        }
        Image::Gray {
            width,
            height,
            stride,
            data,
        } => {
            let rows = Rows::new(*width, *height, *stride, data, 1)?;
            compress(Gray(rows), quality, SamplingFactor::R_4_4_4)
        }
    }
}

fn compress(
    image: impl ImageBuffer,
    quality: u8,
    sampling: SamplingFactor,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(usize::from(image.width()) * usize::from(image.height()) / 4);
    let mut encoder = Encoder::new(&mut out, quality.clamp(1, 100));
    encoder.set_sampling_factor(sampling);
    encoder
        .encode_image(image)
        .map_err(|e| format!("encoding JPEG failed: {e}"))?;
    Ok(out)
}

/// A frame's rows, checked to be all there.
struct Rows<'a> {
    width: u16,
    height: u16,
    stride: usize,
    data: &'a [u8],
}

impl<'a> Rows<'a> {
    fn new(
        width: u32,
        height: u32,
        stride: usize,
        data: &'a [u8],
        bytes_per_pixel: usize,
    ) -> Result<Rows<'a>, String> {
        let (Ok(w), Ok(h)) = (u16::try_from(width), u16::try_from(height)) else {
            return Err(format!(
                "a {width}x{height} frame is larger than JPEG allows"
            ));
        };
        if w == 0 || h == 0 {
            return Err("an empty frame".into());
        }
        if stride < width as usize * bytes_per_pixel {
            return Err(format!("a stride of {stride} for {width} pixels"));
        }
        let need = stride * (height as usize - 1) + width as usize * bytes_per_pixel;
        if data.len() < need {
            return Err(format!(
                "a {width}x{height} frame of {} bytes, short of {need}",
                data.len()
            ));
        }
        Ok(Rows {
            width: w,
            height: h,
            stride,
            data,
        })
    }

    fn row(&self, y: u16, bytes_per_pixel: usize) -> &[u8] {
        let start = self.stride * usize::from(y);
        &self.data[start..start + usize::from(self.width) * bytes_per_pixel]
    }
}

/// Y0 U Y1 V: each pair of pixels shares its chroma, handed to the encoder per pixel (it subsamples 4:2:2 itself).
struct Yuy2<'a>(Rows<'a>);

impl ImageBuffer for Yuy2<'_> {
    fn get_jpeg_color_type(&self) -> JpegColorType {
        JpegColorType::Ycbcr
    }
    fn width(&self) -> u16 {
        self.0.width
    }
    fn height(&self) -> u16 {
        self.0.height
    }
    fn fill_buffers(&self, y: u16, buffers: &mut [Vec<u8>; 4]) {
        let row = self.0.row(y, 2);
        let width = usize::from(self.0.width);
        for x in 0..width {
            let pair = &row[(x & !1) * 2..];
            buffers[0].push(row[x * 2]);
            // An odd width's last pixel has no V of its own: its U stands in.
            buffers[1].push(pair[1]);
            buffers[2].push(*pair.get(3).unwrap_or(&pair[1]));
        }
    }
}

/// A Y plane, then U V interleaved at half the width and half the rows.
struct Nv12<'a> {
    rows: Rows<'a>,
    chroma: usize,
}

impl ImageBuffer for Nv12<'_> {
    fn get_jpeg_color_type(&self) -> JpegColorType {
        JpegColorType::Ycbcr
    }
    fn width(&self) -> u16 {
        self.rows.width
    }
    fn height(&self) -> u16 {
        self.rows.height
    }
    fn fill_buffers(&self, y: u16, buffers: &mut [Vec<u8>; 4]) {
        let luma = self.rows.row(y, 1);
        let start = self.chroma + self.rows.stride * usize::from(y / 2);
        let uv = &self.rows.data[start..];
        for (x, &l) in luma.iter().enumerate() {
            buffers[0].push(l);
            buffers[1].push(uv[x & !1]);
            buffers[2].push(uv[(x & !1) + 1]);
        }
    }
}

struct Gray<'a>(Rows<'a>);

impl ImageBuffer for Gray<'_> {
    fn get_jpeg_color_type(&self) -> JpegColorType {
        JpegColorType::Luma
    }
    fn width(&self) -> u16 {
        self.0.width
    }
    fn height(&self) -> u16 {
        self.0.height
    }
    fn fill_buffers(&self, y: u16, buffers: &mut [Vec<u8>; 4]) {
        buffers[0].extend_from_slice(self.0.row(y, 1));
    }
}

/// The camera's JPEG, with the standard Huffman tables put before its scan when it has none of its own; refused when
/// it is not a JPEG at all (a frame cut short, a driver's garbage), which the capture drops.
pub fn with_huffman(jpeg: &[u8]) -> Result<Vec<u8>, String> {
    if jpeg.len() < 4 || jpeg[..2] != [0xff, 0xd8] {
        return Err("a frame that is not a JPEG".into());
    }
    let mut at = 2;
    let scan = loop {
        // Fill bytes before a marker are allowed.
        while at < jpeg.len() && jpeg[at] == 0xff && jpeg.get(at + 1) == Some(&0xff) {
            at += 1;
        }
        if at + 4 > jpeg.len() || jpeg[at] != 0xff {
            return Err("a JPEG whose headers do not reach a scan".into());
        }
        match jpeg[at + 1] {
            0xc4 => return Ok(jpeg.to_vec()),
            0xda => break at,
            // Markers without a length.
            0x01 | 0xd0..=0xd7 => at += 2,
            _ => {
                let len = usize::from(u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]));
                if len < 2 {
                    return Err("a JPEG with a broken header".into());
                }
                at += 2 + len;
            }
        }
    };
    let mut out = Vec::with_capacity(jpeg.len() + STANDARD_DHT_LEN + 4);
    out.extend_from_slice(&jpeg[..scan]);
    out.extend_from_slice(&[0xff, 0xc4]);
    out.extend_from_slice(&((STANDARD_DHT_LEN + 2) as u16).to_be_bytes());
    for (class_id, lengths, values) in STANDARD_TABLES {
        out.push(class_id);
        out.extend_from_slice(lengths);
        out.extend_from_slice(values);
    }
    out.extend_from_slice(&jpeg[scan..]);
    Ok(out)
}

// The payload of one DHT segment holding all four tables: each its class and id, 16 code-length counts, its values.
const STANDARD_DHT_LEN: usize = 4 * 17 + 12 + 12 + 162 + 162;

type Table = (u8, &'static [u8; 16], &'static [u8]);

/// JPEG's Annex K tables (K.3), as every MJPEG camera that leaves its own out assumes: luma DC, luma AC, chroma DC,
/// chroma AC.
const STANDARD_TABLES: [Table; 4] = [
    (0x00, &LUMA_DC_LENGTHS, &DC_VALUES),
    (0x10, &LUMA_AC_LENGTHS, &LUMA_AC_VALUES),
    (0x01, &CHROMA_DC_LENGTHS, &DC_VALUES),
    (0x11, &CHROMA_AC_LENGTHS, &CHROMA_AC_VALUES),
];

const LUMA_DC_LENGTHS: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const CHROMA_DC_LENGTHS: [u8; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALUES: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const LUMA_AC_LENGTHS: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const CHROMA_AC_LENGTHS: [u8; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
#[rustfmt::skip]
const LUMA_AC_VALUES: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];
#[rustfmt::skip]
const CHROMA_AC_VALUES: [u8; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(jpeg: &[u8]) -> (jpeg_decoder::ImageInfo, Vec<u8>) {
        let mut decoder = jpeg_decoder::Decoder::new(jpeg);
        let pixels = decoder.decode().expect("the JPEG decodes");
        (decoder.info().unwrap(), pixels)
    }

    /// A frame of `width`x`height` YUY2: luma a left-to-right ramp, chroma a fixed blue-ish tint.
    fn yuy2(width: u32, height: u32, stride: usize) -> Image {
        let mut data = vec![0_u8; stride * height as usize];
        for y in 0..height as usize {
            for x in 0..width as usize {
                data[y * stride + x * 2] = (16 + x * 200 / width as usize) as u8;
                data[y * stride + x * 2 + 1] = if x % 2 == 0 { 160 } else { 110 };
            }
        }
        Image::Yuy2 {
            width,
            height,
            stride,
            data,
        }
    }

    fn mean(pixels: &[u8]) -> f64 {
        pixels.iter().map(|&p| f64::from(p)).sum::<f64>() / pixels.len() as f64
    }

    #[test]
    fn raw_frames_encode_to_jpegs_of_their_size_and_picture() {
        // An odd width and a padded stride, as drivers hand them over.
        let (info, pixels) = decode(&encode(&yuy2(63, 17, 140), 80).unwrap());
        assert_eq!((info.width, info.height), (63, 17));
        assert_eq!(info.pixel_format, jpeg_decoder::PixelFormat::RGB24);
        // The ramp survives: the left darker than the right.
        let row = &pixels[..63 * 3];
        assert!(
            mean(&row[..30]) + 40.0 < mean(&row[63 * 3 - 30..]),
            "{row:?}"
        );

        let (width, height, stride) = (32_u32, 16_u32, 40_usize);
        let mut data = vec![128_u8; stride * height as usize * 3 / 2];
        data[..stride * height as usize].fill(200);
        let (info, pixels) = decode(
            &encode(
                &Image::Nv12 {
                    width,
                    height,
                    stride,
                    data,
                },
                90,
            )
            .unwrap(),
        );
        assert_eq!((info.width, info.height), (32, 16));
        // Luma 200 with neutral chroma is grey 200 in RGB (JPEG's YCbCr is full range).
        assert!(
            pixels.iter().all(|&p| (190..=215).contains(&p)),
            "{:?}",
            &pixels[..12]
        );

        let gray = Image::Gray {
            width: 8,
            height: 8,
            stride: 8,
            data: (0..64).map(|i| (i * 4) as u8).collect(),
        };
        let (info, pixels) = decode(&encode(&gray, 95).unwrap());
        assert_eq!(info.pixel_format, jpeg_decoder::PixelFormat::L8);
        assert_eq!(pixels.len(), 64);
    }

    #[test]
    fn a_frame_shorter_than_it_says_is_refused_not_read_past() {
        let Image::Yuy2 { data, .. } = yuy2(16, 16, 32) else {
            unreachable!()
        };
        let short = Image::Yuy2 {
            width: 16,
            height: 16,
            stride: 32,
            data: data[..data.len() - 1].to_vec(),
        };
        assert!(encode(&short, 80).is_err());
        let nv12 = Image::Nv12 {
            width: 16,
            height: 16,
            stride: 16,
            data: vec![0; 16 * 16],
        };
        assert!(encode(&nv12, 80).is_err(), "no chroma plane");
    }

    /// The JPEG without its DHT segments, as an MJPEG camera sends it.
    fn without_huffman(jpeg: &[u8]) -> Vec<u8> {
        let mut out = jpeg[..2].to_vec();
        let mut at = 2;
        while jpeg[at + 1] != 0xda {
            let len = usize::from(u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]));
            if jpeg[at + 1] != 0xc4 {
                out.extend_from_slice(&jpeg[at..at + 2 + len]);
            }
            at += 2 + len;
        }
        out.extend_from_slice(&jpeg[at..]);
        out
    }

    #[test]
    fn a_camera_jpeg_without_huffman_tables_gets_the_standard_ones_and_decodes_the_same() {
        let whole = encode(&yuy2(64, 32, 128), 85).unwrap();
        let bare = without_huffman(&whole);
        assert!(bare.len() < whole.len() && !bare.windows(2).any(|w| w == [0xff, 0xc4]));
        let fixed = with_huffman(&bare).unwrap();
        assert_eq!(fixed.len(), bare.len() + 4 + STANDARD_DHT_LEN);
        assert_eq!(decode(&fixed).1, decode(&whole).1);
        // One with tables of its own is passed on untouched.
        assert_eq!(with_huffman(&whole).unwrap(), whole);
        // Not a JPEG, or one cut before its scan.
        assert!(with_huffman(&[0x00, 0x01, 0x02, 0x03]).is_err());
        assert!(with_huffman(&whole[..20]).is_err());
        // The contract's test vector's four bytes are a JPEG's markers and no more: not one a camera sends.
        assert!(with_huffman(&[0xff, 0xd8, 0xff, 0xd9]).is_err());
    }
}
