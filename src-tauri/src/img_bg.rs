use image::{ImageFormat, Rgba};
use std::collections::VecDeque;
use std::io::Cursor;

/// Removes an outer white background/border using edge-connected BFS flood-fill,
/// preserving any white pixels inside the subject/logo.
/// Returns `Some(png_bytes)` if a white border was detected and removed, or `None` if unchanged.
pub fn remove_white_border_bg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut rgba = load_for_processing(bytes)?;
    strip_white_border(&mut rgba).then(|| encode_png(rgba)).flatten()
}

/// Prepares an image for the dark mail canvas: removes a white border (see above) and turns
/// dark artwork on a transparent background (black logos and icons, also after the white
/// border is gone) light, since it would vanish on the dark background otherwise.
/// None if neither applies.
pub fn adapt_for_dark_canvas(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut rgba = load_for_processing(bytes)?;
    let stripped = strip_white_border(&mut rgba);
    let lightened = lighten_dark_on_transparent(&mut rgba);
    if stripped || lightened {
        encode_png(rgba)
    } else {
        None
    }
}

fn load_for_processing(bytes: &[u8]) -> Option<image::RgbaImage> {
    let rgba = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = rgba.dimensions();
    // Skip tiny 1px tracking pixels or huge high-res photographs
    if w < 8 || h < 8 || w > 1200 || h > 1200 {
        return None;
    }
    Some(rgba)
}

fn encode_png(rgba: image::RgbaImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .ok()?;
    Some(out)
}

/// Inverts the colours of images that are mostly dark artwork on a transparent background
/// (keeps alpha). Returns whether it changed the image.
fn lighten_dark_on_transparent(rgba: &mut image::RgbaImage) -> bool {
    let total = rgba.width() as u64 * rgba.height() as u64;
    let (mut transparent, mut opaque, mut dark) = (0u64, 0u64, 0u64);
    for p in rgba.pixels() {
        if p[3] < 40 {
            transparent += 1;
        } else {
            opaque += 1;
            let lum = (299 * p[0] as u32 + 587 * p[1] as u32 + 114 * p[2] as u32) / 1000;
            if lum < 90 {
                dark += 1;
            }
        }
    }
    let applies = transparent * 100 >= total * 15 && opaque * 100 >= total && dark * 100 >= opaque * 70;
    if applies {
        for p in rgba.pixels_mut() {
            if p[3] > 0 {
                *p = Rgba([255 - p[0], 255 - p[1], 255 - p[2], p[3]]);
            }
        }
    }
    applies
}

/// The flood fill behind `remove_white_border_bg`; returns whether a border was removed.
fn strip_white_border(rgba: &mut image::RgbaImage) -> bool {
    let (w, h) = rgba.dimensions();

    let is_near_white = |p: Rgba<u8>| -> bool {
        if p[3] < 220 {
            return false;
        }
        let max_c = p[0].max(p[1]).max(p[2]);
        let min_c = p[0].min(p[1]).min(p[2]);
        min_c >= 234 && (max_c - min_c) <= 20
    };

    // Check if the outer perimeter is predominantly near-white (indicating a white box/margin)
    let mut border_total = 0u32;
    let mut border_white = 0u32;
    let mut queue: VecDeque<(u32, u32)> = VecDeque::new();
    let mut visited = vec![false; (w * h) as usize];

    let mut check_border = |x: u32, y: u32| {
        border_total += 1;
        let p = *rgba.get_pixel(x, y);
        if is_near_white(p) {
            border_white += 1;
            let idx = (y * w + x) as usize;
            if !visited[idx] {
                visited[idx] = true;
                queue.push_back((x, y));
            }
        }
    };

    for x in 0..w {
        check_border(x, 0);
        check_border(x, h - 1);
    }
    for y in 1..(h - 1) {
        check_border(0, y);
        check_border(w - 1, y);
    }

    // Require at least 55% of the outer border to be near-white
    if border_total == 0 || (border_white as f32 / border_total as f32) < 0.55 {
        return false;
    }

    // BFS flood-fill from white border pixels only (interior white stays untouched!)
    let mut removed = vec![false; (w * h) as usize];
    while let Some((x, y)) = queue.pop_front() {
        let idx = (y * w + x) as usize;
        removed[idx] = true;
        rgba.put_pixel(x, y, Rgba([255, 255, 255, 0]));

        let neighbors = [
            x.checked_sub(1).map(|nx| (nx, y)),
            (x + 1 < w).then_some((x + 1, y)),
            y.checked_sub(1).map(|ny| (x, ny)),
            (y + 1 < h).then_some((x, y + 1)),
        ];

        for (nx, ny) in neighbors.into_iter().flatten() {
            let nidx = (ny * w + nx) as usize;
            if !visited[nidx] {
                let np = *rgba.get_pixel(nx, ny);
                if is_near_white(np) {
                    visited[nidx] = true;
                    queue.push_back((nx, ny));
                }
            }
        }
    }

    // Soft anti-aliased edge feathering on 1px boundary next to removed background
    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) as usize;
            if removed[idx] {
                continue;
            }
            let touches_removed = [
                x.checked_sub(1).map(|nx| (nx, y)),
                (x + 1 < w).then_some((x + 1, y)),
                y.checked_sub(1).map(|ny| (x, ny)),
                (y + 1 < h).then_some((x, y + 1)),
            ]
            .into_iter()
            .flatten()
            .any(|(nx, ny)| removed[(ny * w + nx) as usize]);

            if touches_removed {
                let p = *rgba.get_pixel(x, y);
                let max_c = p[0].max(p[1]).max(p[2]);
                let min_c = p[0].min(p[1]).min(p[2]);
                // Feather light neutral anti-aliased fringe pixels smoothly
                if min_c >= 190 && (max_c - min_c) <= 28 && p[3] > 0 {
                    let lum = (p[0] as u32 + p[1] as u32 + p[2] as u32) / 3;
                    let factor = ((245u32.saturating_sub(lum)) as f32 / 55.0).clamp(0.0, 1.0);
                    let new_a = (p[3] as f32 * factor) as u8;
                    rgba.put_pixel(x, y, Rgba([p[0], p[1], p[2], new_a]));
                }
            }
        }
    }

    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(img: image::RgbaImage) -> Vec<u8> {
        encode_png(img).unwrap()
    }

    #[test]
    fn dark_icon_on_transparent_becomes_light() {
        // Black ring on a transparent background, like Instagram's device icon.
        let img = image::RgbaImage::from_fn(40, 40, |x, y| {
            let d = ((x as i32 - 20).pow(2) + (y as i32 - 20).pow(2)) as f32;
            if (12.0..16.0).contains(&d.sqrt()) { Rgba([0, 0, 0, 255]) } else { Rgba([0, 0, 0, 0]) }
        });
        let out = image::load_from_memory(&adapt_for_dark_canvas(&png(img)).unwrap()).unwrap().to_rgba8();
        assert_eq!(*out.get_pixel(20, 6), Rgba([255, 255, 255, 255]));
        assert_eq!(out.get_pixel(20, 20)[3], 0);
    }

    #[test]
    fn black_logo_on_white_box_is_cut_out_and_lightened() {
        let img = image::RgbaImage::from_fn(40, 20, |x, _| if (10..30).contains(&x) { Rgba([10, 10, 10, 255]) } else { Rgba([255, 255, 255, 255]) });
        let out = image::load_from_memory(&adapt_for_dark_canvas(&png(img)).unwrap()).unwrap().to_rgba8();
        assert_eq!(out.get_pixel(2, 10)[3], 0);
        assert_eq!(*out.get_pixel(20, 10), Rgba([245, 245, 245, 255]));
    }

    #[test]
    fn photos_and_colourful_icons_stay() {
        let photo = image::RgbaImage::from_fn(40, 40, |x, y| Rgba([(x * 6) as u8, (y * 6) as u8, 90, 255]));
        assert!(adapt_for_dark_canvas(&png(photo)).is_none());
        let pink = image::RgbaImage::from_fn(40, 40, |x, _| if x < 20 { Rgba([230, 40, 120, 255]) } else { Rgba([0, 0, 0, 0]) });
        assert!(adapt_for_dark_canvas(&png(pink)).is_none());
    }
}
