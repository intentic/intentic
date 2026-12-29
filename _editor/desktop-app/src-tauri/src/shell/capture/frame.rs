//! What a monitor showed at one moment, pixel for pixel, and the parts cut out of it. Pure.

use serde::{Deserialize, Serialize};

/// A part of a picture, in its own pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Area {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// Three bytes a pixel, row after row.
    rgb: Vec<u8>,
}

impl Frame {
    /// The picture in a binary PPM, which is what grim hands over soonest: nothing is packed.
    pub fn of_ppm(mut bytes: Vec<u8>) -> Option<Self> {
        let mut words = Vec::with_capacity(4);
        let mut at = 0;
        while words.len() < 4 {
            let from = at
                + bytes[at..]
                    .iter()
                    .position(|byte| !byte.is_ascii_whitespace())?;
            let to = from + bytes[from..].iter().position(u8::is_ascii_whitespace)?;
            words.push(std::str::from_utf8(&bytes[from..to]).ok()?.to_string());
            at = to;
        }
        let (width, height) = (words[1].parse().ok()?, words[2].parse().ok()?);
        if words[0] != "P6" || words[3] != "255" {
            return None;
        }
        // One white space ends the head.
        let rgb = bytes.split_off(at + 1);
        Self::whole(width, height, rgb)
    }

    fn whole(width: u32, height: u32, rgb: Vec<u8>) -> Option<Self> {
        let is_whole = width > 0 && height > 0 && rgb.len() == width as usize * height as usize * 3;
        is_whole.then_some(Frame { width, height, rgb })
    }

    pub fn of_png(bytes: &[u8]) -> Option<Self> {
        let (info, held) = unpacked(bytes, png::Transformations::normalize_to_color8())?;
        let rgb = match info.color_type {
            png::ColorType::Rgb => held,
            png::ColorType::Rgba => held
                .as_chunks::<4>()
                .0
                .iter()
                .flat_map(|it| [it[0], it[1], it[2]])
                .collect(),
            png::ColorType::Grayscale => held.iter().flat_map(|it| [*it; 3]).collect(),
            _ => return None,
        };
        Self::whole(info.width, info.height, rgb)
    }

    /// The size of a PNG and its pixels, four bytes each: the fourth is how little is seen through.
    pub fn rgba_of_png(bytes: &[u8]) -> Option<((u32, u32), Vec<u8>)> {
        let kept = png::Transformations::normalize_to_color8() | png::Transformations::ALPHA;
        let (info, held) = unpacked(bytes, kept)?;
        (info.color_type == png::ColorType::Rgba).then_some(((info.width, info.height), held))
    }

    /// Four bytes a pixel, as a page's canvas takes them.
    pub fn rgba(&self) -> Vec<u8> {
        let mut rgba = vec![255; self.rgb.len() / 3 * 4];
        let pixels = self.rgb.as_chunks::<3>().0;
        for (to, from) in rgba.as_chunks_mut::<4>().0.iter_mut().zip(pixels) {
            to[..3].copy_from_slice(from);
        }
        rgba
    }

    pub fn all(&self) -> Area {
        Area {
            x: 0,
            y: 0,
            width: self.width,
            height: self.height,
        }
    }

    /// The part of `area` that is in it; none where nothing is.
    pub fn within(&self, area: Area) -> Option<Area> {
        let (x, y) = (area.x.min(self.width), area.y.min(self.height));
        let width = area.width.min(self.width - x);
        let height = area.height.min(self.height - y);
        (width > 0 && height > 0).then_some(Area {
            x,
            y,
            width,
            height,
        })
    }

    pub fn cut(&self, area: Area) -> Option<Self> {
        let area = self.within(area)?;
        let row = self.width as usize * 3;
        let (from, long) = (area.x as usize * 3, area.width as usize * 3);
        let rows = self.rgb.chunks_exact(row).skip(area.y as usize);
        let rgb = rows
            .take(area.height as usize)
            .flat_map(|row| &row[from..from + long])
            .copied()
            .collect();
        Self::whole(area.width, area.height, rgb)
    }

    pub fn png(&self) -> Result<Vec<u8>, String> {
        png_of((self.width, self.height), png::ColorType::Rgb, &self.rgb)
    }
}

fn unpacked(bytes: &[u8], kept: png::Transformations) -> Option<(png::OutputInfo, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(kept);
    let mut reader = decoder.read_info().ok()?;
    let mut held = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut held).ok()?;
    held.truncate(info.buffer_size());
    Some((info, held))
}

/// Packed soon rather than small: somebody waits for each of these, who pressed a key or a sign on the bar.
pub fn png_of(size: (u32, u32), colour: png::ColorType, pixels: &[u8]) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(pixels.len() / 4);
    let mut encoder = png::Encoder::new(&mut bytes, size.0, size.1);
    encoder.set_color(colour);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
    writer
        .write_image_data(pixels)
        .map_err(|error| error.to_string())?;
    writer.finish().map_err(|error| error.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Four pixels wide and three high, each of its place's own colour.
    fn frame() -> Frame {
        let rgb = (0..12u8).flat_map(|at| [at, at + 100, 7]).collect();
        Frame::whole(4, 3, rgb).unwrap()
    }

    #[test]
    fn a_ppm_is_read_with_a_white_byte_first_among_its_pixels() {
        // The first pixel begins with a byte that reads as white space, which is not the head's.
        let mut ppm = b"P6\n2 1\n255\n".to_vec();
        ppm.extend([10, 32, 9, 1, 2, 3]);
        let read = Frame::of_ppm(ppm).unwrap();
        assert_eq!((read.width, read.height), (2, 1));
        assert_eq!(read.rgba(), [10, 32, 9, 255, 1, 2, 3, 255]);
    }

    #[test]
    fn a_ppm_cut_short_or_of_another_kind_is_none() {
        for bad in [
            &b""[..],
            b"P6\n2 1\n255\n\x01\x02",
            b"P5\n1 1\n255\n\x01\x02\x03",
            b"P6\n0 0\n255\n",
            b"P6 2",
        ] {
            assert!(Frame::of_ppm(bad.to_vec()).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn a_part_is_the_pixels_of_its_place() {
        let part = frame()
            .cut(Area {
                x: 1,
                y: 1,
                width: 2,
                height: 2,
            })
            .unwrap();
        let first: Vec<u8> = part
            .rgb
            .as_chunks::<3>()
            .0
            .iter()
            .map(|pixel| pixel[0])
            .collect();
        assert_eq!(first, [5, 6, 9, 10]);
    }

    #[test]
    fn a_part_that_reaches_past_the_edge_ends_at_it() {
        let area = |x, y, width, height| Area {
            x,
            y,
            width,
            height,
        };
        assert_eq!(frame().within(area(3, 2, 9, 9)), Some(area(3, 2, 1, 1)));
        assert_eq!(frame().within(area(4, 0, 1, 1)), None);
        assert_eq!(frame().within(area(0, 0, 0, 2)), None);
        assert_eq!(frame().within(area(u32::MAX, 0, u32::MAX, 1)), None);
    }

    #[test]
    fn a_png_brings_back_the_same_picture() {
        let png = frame().png().unwrap();
        assert!(Frame::of_png(&png).unwrap() == frame());
        assert!(Frame::of_png(b"no picture").is_none());
    }
}
