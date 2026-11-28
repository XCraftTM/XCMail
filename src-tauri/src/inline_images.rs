//! Images embedded in an outgoing HTML body.
//!
//! The compose editor holds pasted/dropped images as `data:` URLs. Many mail clients (Gmail
//! among them) don't display `data:` images in received mail, so before sending every such
//! image becomes a real inline MIME part (`Content-ID`, multipart/related) and the `<img>`
//! points to it via `cid:`.

use base64::Engine;
use regex::Regex;
use std::sync::OnceLock;

/// Per message, all embedded images together.
pub const MAX_INLINE_IMAGES_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct InlineImagePart {
    /// Content-ID without angle brackets, e.g. `xcmail-img-1@xcmail`.
    pub content_id: String,
    pub content_type: String,
    pub file_name: String,
    pub bytes: Vec<u8>,
}

fn data_img_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // <img ... src="data:image/png;base64,...."> — double or single quotes. Only raster types:
    // SVG can carry scripts and is not reliably shown by mail clients anyway.
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image/(?:png|jpe?g|gif|webp|bmp));base64,([A-Za-z0-9+/=\s]+)["']"#,
        )
        .unwrap()
    })
}

fn extension_for(content_type: &str) -> &'static str {
    match content_type {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        _ => "bin",
    }
}

/// Replaces every `data:image/...;base64,...` `<img src>` in `html` by `cid:` references and
/// returns the decoded images as parts. Identical images are attached once. Images that
/// can't be decoded are left as they are.
pub fn extract_inline_images(html: &str) -> Result<(String, Vec<InlineImagePart>), String> {
    let mut parts: Vec<InlineImagePart> = Vec::new();
    let mut total = 0usize;
    let mut error: Option<String> = None;

    let replaced = data_img_re().replace_all(html, |caps: &regex::Captures| {
        let whole = caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string();
        if error.is_some() {
            return whole;
        }
        let prefix = &caps[1];
        let quote = &caps[2];
        let content_type = caps[3].to_ascii_lowercase().replace("image/jpg", "image/jpeg");
        let b64: String = caps[4].chars().filter(|c| !c.is_whitespace()).collect();
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()) else {
            return whole;
        };

        let content_id = match parts.iter().find(|p| p.bytes == bytes) {
            Some(existing) => existing.content_id.clone(),
            None => {
                total += bytes.len();
                if total > MAX_INLINE_IMAGES_BYTES {
                    error = Some(crate::i18n::tr(
                        "Eingebettete Bilder dürfen zusammen höchstens 25 MiB groß sein.",
                        "Embedded images can be at most 25 MiB in total.",
                    ));
                    return whole;
                }
                let n = parts.len() + 1;
                let content_id = format!("xcmail-img-{n}@xcmail");
                parts.push(InlineImagePart {
                    file_name: format!("bild-{n}.{}", extension_for(&content_type)),
                    content_id: content_id.clone(),
                    content_type,
                    bytes,
                });
                content_id
            }
        };
        format!("{prefix}{quote}cid:{content_id}{quote}")
    });

    if let Some(e) = error {
        return Err(e);
    }
    Ok((replaced.into_owned(), parts))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1x1 transparent PNG
    const PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

    #[test]
    fn data_images_become_cid_parts() {
        let html = format!(
            r#"<p>Hallo</p><img alt="a" src="data:image/png;base64,{PNG_B64}" style="max-width:100%"><img src='data:image/png;base64,{PNG_B64}'>"#
        );
        let (out, parts) = extract_inline_images(&html).unwrap();
        assert_eq!(parts.len(), 1, "identical images are attached once");
        assert_eq!(parts[0].content_type, "image/png");
        assert_eq!(parts[0].file_name, "bild-1.png");
        assert!(parts[0].bytes.starts_with(b"\x89PNG"));
        assert!(!out.contains("data:"));
        assert_eq!(out.matches("cid:xcmail-img-1@xcmail").count(), 2);
        assert!(out.contains(r#"alt="a""#) && out.contains("style=\"max-width:100%\""));
    }

    #[test]
    fn other_content_is_untouched() {
        let html = r#"<img src="https://example.com/a.png"><img src="cid:existing"><img src="data:image/svg+xml;base64,PHN2Zz4=">"#;
        let (out, parts) = extract_inline_images(html).unwrap();
        assert!(parts.is_empty());
        assert_eq!(out, html);
    }

    #[test]
    fn invalid_base64_is_left_alone() {
        let html = r#"<img src="data:image/png;base64,@@@@">"#;
        let (out, parts) = extract_inline_images(html).unwrap();
        assert!(parts.is_empty());
        assert_eq!(out, html);
    }
}
