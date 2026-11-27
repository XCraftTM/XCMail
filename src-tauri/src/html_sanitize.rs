use crate::models::SanitizedHtmlResult;
use regex::Regex;
use std::sync::OnceLock;

fn dangerous_tags_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(concat!(
            r"(?is)",
            r"<script\b[^>]*>.*?</script\s*>",
            r"|<iframe\b[^>]*>.*?</iframe\s*>",
            r"|<object\b[^>]*>.*?</object\s*>",
            r"|<embed\b[^>]*>.*?</embed\s*>",
            r"|<applet\b[^>]*>.*?</applet\s*>",
            r"|<form\b[^>]*>.*?</form\s*>",
            r"|<meta\b[^>]*>",
            r"|<base\b[^>]*>"
        ))
        .unwrap()
    })
}

fn event_handler_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#).unwrap())
}

fn js_uri_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)href\s*=\s*["']\s*javascript:[^"']*["']"#).unwrap())
}

fn remote_img_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)(?:<img\b[^>]*\bsrc\s*=\s*["']https?://|url\(\s*["']?https?://)"#).unwrap())
}

fn style_script_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>|<style\b[^>]*>.*?</style\s*>").unwrap()
    })
}

fn block_break_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)</?(br|p|div|li|tr|h[1-6])\b[^>]*>").unwrap())
}

fn any_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
}

fn quote_split_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(concat!(
            r"(?is)",
            r#"<div\b[^>]*\bclass\s*=\s*["'][^"']*gmail_quote[^"']*["'][^>]*>"#,
            r#"|<div\b[^>]*\bid\s*=\s*["'](?:divRplyFwdMsg|appendonsend)["'][^>]*>"#,
            r#"|<div\b[^>]*\bstyle\s*=\s*["'][^"']*border-top\s*:\s*solid\s*#[0-9a-f]{3,6}[^"']*["'][^>]*>"#,
            r#"|<hr\b[^>]*>\s*(?:<[^>]+>\s*)*(?:Von|From)\s*:"#,
            r#"|<blockquote\b[^>]*\btype\s*=\s*["']cite["'][^>]*>"#
        ))
        .unwrap()
    })
}

fn collapse_quoted_history(html: &str) -> String {
    if let Some(m) = quote_split_re().find(html) {
        let idx = m.start();
        // Only collapse if there is meaningful message content before the quoted block
        if idx > 24 {
            let (head, tail) = html.split_at(idx);
            return format!(
                r#"{head}<details class="xc-quoted"><summary class="xc-quote-btn" title="Zitierten Text anzeigen">•••</summary><div class="xc-quote-body">{tail}</div></details>"#
            );
        }
    }
    html.to_string()
}

pub fn build_sandboxed_html(
    raw_html: &str,
    fallback_text: &str,
    allow_remote_images: bool,
    dark_canvas: bool,
) -> SanitizedHtmlResult {
    let (content, has_remote) = if !raw_html.trim().is_empty() {
        let mut clean = dangerous_tags_re().replace_all(raw_html, "").to_string();
        clean = event_handler_re().replace_all(&clean, "").to_string();
        clean = js_uri_re().replace_all(&clean, "href=\"#\"").to_string();
        let remote = remote_img_re().is_match(&clean);
        clean = collapse_quoted_history(&clean);
        (clean, remote)
    } else {
        let escaped = html_escape(fallback_text);
        (format!(r#"<div class="xc-plain">{escaped}</div>"#), false)
    };

    let img_src = if allow_remote_images {
        "img-src data: cid: https: http:;"
    } else {
        "img-src data: cid:;"
    };
    let csp = format!("default-src 'none'; style-src 'unsafe-inline'; font-src data:; {img_src}");

    // Crisp white canvas for light mode; smart dark reader canvas for dark mode
    // (inverts light HTML email backgrounds cleanly to #1f1f1f while keeping images/videos natural).
    let (bg, fg, extra_filter) = if dark_canvas {
        (
            "#ffffff",
            "#1a1a1a",
            "html { background: #ffffff; filter: invert(0.88) hue-rotate(180deg); } img, picture, video, svg { filter: invert(1) hue-rotate(180deg); }",
        )
    } else {
        ("#ffffff", "#1f1f1f", "")
    };

    let html = format!(
        r#"<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="{csp}" />
<base target="_blank" />
<style>
  html, body {{
    margin: 0;
    padding: 0;
    height: auto !important;
    min-height: 0 !important;
    overflow: hidden;
    background: {bg};
    color: {fg};
    font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    word-wrap: break-word;
    overflow-wrap: anywhere;
  }}
  #xc-root {{
    padding: 16px 20px;
    overflow-x: auto;
  }}
  a {{ color: #0f6cbd; }}
  img {{ max-width: 100%; height: auto; }}
  table {{ max-width: 100% !important; }}
  pre, code {{ font-family: 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; }}
  blockquote {{ margin: 8px 0; padding-left: 12px; border-left: 3px solid #d1d1d1; opacity: 0.85; }}
  .xc-plain {{ white-space: pre-wrap; }}
  .xc-quoted {{ margin-top: 14px; }}
  .xc-quote-btn {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    list-style: none;
    cursor: pointer;
    user-select: none;
    padding: 1px 10px;
    border-radius: 12px;
    border: 1px solid #c8c8c8;
    background: #f0f0f0;
    color: #444444;
    font-size: 12px;
    letter-spacing: 2px;
    line-height: 18px;
  }}
  .xc-quote-btn::-webkit-details-marker {{ display: none; }}
  .xc-quote-btn:hover {{ background: #e2e2e2; }}
  .xc-quote-body {{ margin-top: 12px; }}
  {extra_filter}
</style>
</head>
<body>
<div id="xc-root">
{content}
</div>
</body>
</html>"#
    );

    SanitizedHtmlResult {
        html,
        has_blocked_remote_images: has_remote && !allow_remote_images,
    }
}

pub fn html_to_plain_text(html: &str) -> String {
    if html.trim().is_empty() {
        return String::new();
    }
    let s = style_script_re().replace_all(html, "");
    let s = block_break_re().replace_all(&s, "\n");
    let s = any_tag_re().replace_all(&s, "");
    decode_basic_entities(&s).trim().to_string()
}

pub fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn decode_basic_entities(input: &str) -> String {
    input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}
