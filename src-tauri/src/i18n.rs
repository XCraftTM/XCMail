//! Language of texts the backend produces (notifications, tray menu, error messages shown in
//! the app). Follows `AppSettings::language`: "de", "en" or "system" (Windows display language).
//!
//! Usage: `tr("Nachricht nicht gefunden", "Message not found")`, or for formatted text
//! `if is_en() { format!(…) } else { format!(…) }`.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

/// Applies the language preference from the settings.
pub fn set_language(pref: &str) {
    ENGLISH.store(english_for(pref, system_is_german), Ordering::Relaxed);
}

fn english_for(pref: &str, system_is_german: impl Fn() -> bool) -> bool {
    match pref {
        "de" => false,
        "en" => true,
        _ => !system_is_german(),
    }
}

pub fn is_en() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// The text in the current language.
pub fn tr(de: &str, en: &str) -> String {
    if is_en() { en } else { de }.to_string()
}

#[cfg(windows)]
fn system_is_german() -> bool {
    // Primary language id of the Windows display language; 0x07 = German.
    let lang_id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    lang_id & 0x3ff == 0x07
}

#[cfg(not(windows))]
fn system_is_german() -> bool {
    std::env::var("LANG").map(|l| l.starts_with("de")).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Pure: tests elsewhere assert German messages, so the global language is never changed here.
    #[test]
    fn resolves_preferences() {
        assert!(!english_for("de", || false));
        assert!(english_for("en", || true));
        assert!(!english_for("system", || true));
        assert!(english_for("system", || false));
    }
}
