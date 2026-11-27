use image::{ImageFormat, Rgba};
use std::collections::VecDeque;
use std::io::Cursor;

/// Removes an outer white background/border using edge-connected BFS flood-fill,
/// preserving any white pixels inside the subject/logo.
/// Returns `Some(png_bytes)` if a white border was detected and removed, or `None` if unchanged.
pub fn remove_white_border_bg(bytes: &[u8]) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    let mut rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();

    // Skip tiny 1px tracking pixels or huge high-res photographs
    if w < 8 || h < 8 || w > 1200 || h > 1200 {
        return None;
    }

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
        return None;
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

    let mut out = Vec::new();
    let mut cursor = Cursor::new(&mut out);
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut cursor, ImageFormat::Png)
        .ok()?;
    Some(out)
}
