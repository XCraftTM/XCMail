use crate::i18n::tr;
use std::fs;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
    pub db_path: PathBuf,
    pub tokens_dir: PathBuf,
    pub attachments_dir: PathBuf,
    pub google_client_config: PathBuf,
    pub settings_path: PathBuf,
    pub window_state_path: PathBuf,
}

impl AppPaths {
    pub fn new(custom_root: Option<PathBuf>) -> Result<Self, String> {
        let root = match custom_root {
            Some(r) => r,
            None => dirs::data_local_dir()
                .ok_or_else(|| tr("LOCALAPPDATA nicht gefunden", "LOCALAPPDATA not found"))?
                .join("XCMail"),
        };

        let tokens_dir = root.join("tokens_v2");
        let attachments_dir = root.join("attachments");

        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        fs::create_dir_all(&tokens_dir).map_err(|e| e.to_string())?;
        fs::create_dir_all(&attachments_dir).map_err(|e| e.to_string())?;

        Ok(Self {
            db_path: root.join("xcmail_v2.db"),
            tokens_dir,
            attachments_dir,
            google_client_config: root.join("google-client.json"),
            settings_path: root.join("settings_v2.json"),
            window_state_path: root.join("window_state.json"),
            root,
        })
    }
}

/// File types "Bild speichern unter…" may write.
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

/// File types "Als .eml speichern" may write.
const EML_EXTENSIONS: &[&str] = &["eml", "txt"];

impl AppPaths {
    /// Checks the target of "Bild speichern unter…". The path comes from the frontend, so it
    /// is only accepted if it looks like what a save dialog returns: an absolute local path
    /// with an image extension, in an existing folder outside XCMail's data directory
    /// (tokens, database, settings). Returns the path to write to.
    pub fn check_image_save_path(&self, target: &str) -> Result<PathBuf, String> {
        self.check_save_path(
            target,
            IMAGE_EXTENSIONS,
            &tr(
                "Bilder können nur als PNG, JPG, GIF, WebP, BMP oder SVG gespeichert werden.",
                "Images can only be saved as PNG, JPG, GIF, WebP, BMP or SVG.",
            ),
        )
    }

    /// Checks the target of "Als .eml speichern" (raw source of a mail) with the same rules
    /// as `check_image_save_path`, but for `.eml` / `.txt` files.
    pub fn check_eml_save_path(&self, target: &str) -> Result<PathBuf, String> {
        self.check_save_path(
            target,
            EML_EXTENSIONS,
            &tr(
                "Der Quelltext kann nur als .eml- oder .txt-Datei gespeichert werden.",
                "The message source can only be saved as an .eml or .txt file.",
            ),
        )
    }

    /// Shared rules for a path returned by a save dialog: absolute local path with one of
    /// `extensions` (lowercase), existing parent folder outside the data directory, no NTFS
    /// stream, and the target is neither a folder nor a link into the data directory.
    fn check_save_path(&self, target: &str, extensions: &[&str], ext_error: &str) -> Result<PathBuf, String> {
        let path = Path::new(target);
        check_local_absolute(path)?;
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| tr("Ungültiger Dateiname.", "Invalid file name."))?;
        // A ':' in the name would address an NTFS alternate data stream of another file.
        if file_name.contains(':') {
            return Err(tr("Ungültiger Dateiname.", "Invalid file name."));
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !extensions.contains(&ext.as_str()) {
            return Err(ext_error.to_string());
        }
        let parent = path.parent().ok_or_else(|| tr("Ungültiger Zielordner.", "Invalid target folder."))?;
        let parent = fs::canonicalize(parent).map_err(|e| format!("{}: {e}", tr("Zielordner nicht gefunden", "Target folder not found")))?;
        let target = parent.join(file_name);
        if self.is_in_data_dir(&target) {
            return Err(data_dir_error());
        }
        // An existing link could point somewhere else (e.g. into the data directory).
        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.is_dir() {
                return Err(tr("Das Ziel ist ein Ordner.", "The target is a folder."));
            }
            if meta.file_type().is_symlink() {
                let resolved = fs::canonicalize(&target).map_err(|e| e.to_string())?;
                if resolved.is_dir() || self.is_in_data_dir(&resolved) {
                    return Err(data_dir_error());
                }
            }
        }
        Ok(target)
    }

    /// Checks a file the user wants to attach: an absolute local path to an existing regular
    /// file. XCMail's own data (tokens, database, settings, OAuth client) can't be attached;
    /// downloaded attachments (`attachments_dir`) can.
    pub fn check_attachment_path(&self, path: &str) -> Result<(), String> {
        let p = Path::new(path);
        let label = tr("Anhang", "Attachment");
        check_local_absolute(p).map_err(|e| format!("{label} '{path}': {e}"))?;
        let resolved = fs::canonicalize(p).map_err(|e| {
            if crate::i18n::is_en() {
                format!("Attachment '{path}' not found: {e}")
            } else {
                format!("Anhang '{path}' nicht gefunden: {e}")
            }
        })?;
        let meta = fs::metadata(&resolved).map_err(|e| format!("{label} '{path}': {e}"))?;
        if !meta.is_file() {
            return Err(format!("{}: {path}", tr("Anhang ist keine Datei", "Attachment is not a file")));
        }
        let in_attachments = fs::canonicalize(&self.attachments_dir)
            .map(|dir| resolved.starts_with(dir))
            .unwrap_or(false);
        if self.is_in_data_dir(&resolved) && !in_attachments {
            return Err(format!(
                "{}: {path}",
                tr(
                    "Dateien aus dem Datenordner von XCMail können nicht angehängt werden",
                    "Files from XCMail's data folder can't be attached",
                )
            ));
        }
        Ok(())
    }

    /// `path` must already be canonical.
    fn is_in_data_dir(&self, path: &Path) -> bool {
        fs::canonicalize(&self.root)
            .map(|root| path.starts_with(root))
            .unwrap_or(false)
    }
}

fn data_dir_error() -> String {
    tr(
        "In den Datenordner von XCMail kann nicht gespeichert werden.",
        "Can't save into XCMail's data folder.",
    )
}

/// Accepts only absolute paths on a drive letter (`C:\…`, mapped network drives included)
/// without `..`. Rejected on Windows: UNC paths (`\\server\share`; opening one makes Windows
/// authenticate to that server), `\\?\` and `\\.\` verbatim/device paths, and drive- or
/// root-relative paths.
pub(crate) fn check_local_absolute(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err(tr("Pfad muss absolut sein.", "The path must be absolute."));
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        match path.components().next() {
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)) => {}
            _ => return Err(tr("Netzwerk- und Gerätepfade werden nicht unterstützt.", "Network and device paths aren't supported.")),
        }
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(tr("Pfad darf kein '..' enthalten.", "The path can't contain '..'."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths() -> (AppPaths, PathBuf) {
        let base = std::env::temp_dir().join(format!("xcmail_paths_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::new(Some(base.join("data"))).unwrap();
        fs::create_dir_all(base.join("outside")).unwrap();
        (paths, base)
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn image_save_path_rules() {
        let (paths, base) = temp_paths();
        let outside = base.join("outside");

        let ok = paths.check_image_save_path(&s(&outside.join("Bild.PNG"))).unwrap();
        assert_eq!(ok.file_name().unwrap(), "Bild.PNG");
        for ext in ["jpg", "jpeg", "gif", "webp", "bmp", "svg"] {
            assert!(paths.check_image_save_path(&s(&outside.join(format!("x.{ext}")))).is_ok(), "{ext}");
        }

        // Wrong type, relative, data directory, '..', missing folder, directory as target
        assert!(paths.check_image_save_path(&s(&outside.join("x.exe"))).is_err());
        assert!(paths.check_image_save_path(&s(&outside.join("noext"))).is_err());
        assert!(paths.check_image_save_path("bild.png").is_err());
        assert!(paths.check_image_save_path(&s(&paths.root.join("x.png"))).is_err());
        assert!(paths.check_image_save_path(&s(&paths.tokens_dir.join("x.png"))).is_err());
        assert!(paths
            .check_image_save_path(&s(&outside.join("..").join("data").join("x.png")))
            .is_err());
        assert!(paths.check_image_save_path(&s(&outside.join("fehlt").join("x.png"))).is_err());
        fs::create_dir_all(outside.join("ordner.png")).unwrap();
        assert!(paths.check_image_save_path(&s(&outside.join("ordner.png"))).is_err());

        #[cfg(windows)]
        {
            assert!(paths.check_image_save_path(r"\\server\share\x.png").is_err());
            assert!(paths.check_image_save_path(r"\\?\C:\x.png").is_err());
            assert!(paths.check_image_save_path(r"\\.\C:\x.png").is_err());
            assert!(paths.check_image_save_path(r"C:x.png").is_err());
            assert!(paths
                .check_image_save_path(&format!("{}:stream.png", s(&outside.join("a.txt"))))
                .is_err());
        }

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn eml_save_path_rules() {
        let (paths, base) = temp_paths();
        let outside = base.join("outside");

        let ok = paths.check_eml_save_path(&s(&outside.join("Rechnung März.EML"))).unwrap();
        assert_eq!(ok.file_name().unwrap(), "Rechnung März.EML");
        assert!(paths.check_eml_save_path(&s(&outside.join("quelltext.txt"))).is_ok());
        // Overwriting an existing file is fine (the save dialog already asked).
        fs::write(outside.join("alt.eml"), b"x").unwrap();
        assert!(paths.check_eml_save_path(&s(&outside.join("alt.eml"))).is_ok());

        // Wrong type, relative, data directory, '..', missing folder, directory as target
        assert!(paths.check_eml_save_path(&s(&outside.join("x.png"))).is_err());
        assert!(paths.check_eml_save_path(&s(&outside.join("x.eml.exe"))).is_err());
        assert!(paths.check_eml_save_path(&s(&outside.join("noext"))).is_err());
        assert!(paths.check_eml_save_path("mail.eml").is_err());
        assert!(paths.check_eml_save_path(&s(&paths.root.join("x.eml"))).is_err());
        assert!(paths.check_eml_save_path(&s(&paths.tokens_dir.join("x.txt"))).is_err());
        assert!(paths.check_eml_save_path(&s(&paths.attachments_dir.join("x.eml"))).is_err());
        assert!(paths
            .check_eml_save_path(&s(&outside.join("..").join("data").join("x.eml")))
            .is_err());
        assert!(paths.check_eml_save_path(&s(&outside.join("fehlt").join("x.eml"))).is_err());
        fs::create_dir_all(outside.join("ordner.eml")).unwrap();
        assert!(paths.check_eml_save_path(&s(&outside.join("ordner.eml"))).is_err());

        #[cfg(windows)]
        {
            assert!(paths.check_eml_save_path(r"\\server\share\x.eml").is_err());
            assert!(paths.check_eml_save_path(r"\\?\C:\x.eml").is_err());
            assert!(paths.check_eml_save_path(r"\\.\C:\x.eml").is_err());
            assert!(paths.check_eml_save_path(r"C:x.eml").is_err());
            assert!(paths
                .check_eml_save_path(&format!("{}:stream.eml", s(&outside.join("a.txt"))))
                .is_err());
        }

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn attachment_path_rules() {
        let (paths, base) = temp_paths();
        let outside = base.join("outside");
        let file = outside.join("Bericht.pdf");
        fs::write(&file, b"%PDF").unwrap();
        let downloaded = paths.attachments_dir.join("m1_rechnung.pdf");
        fs::write(&downloaded, b"%PDF").unwrap();
        fs::write(&paths.settings_path, b"{}").unwrap();

        assert!(paths.check_attachment_path(&s(&file)).is_ok());
        assert!(paths.check_attachment_path(&s(&downloaded)).is_ok(), "downloaded attachments may be forwarded");

        assert!(paths.check_attachment_path("Bericht.pdf").is_err());
        assert!(paths.check_attachment_path(&s(&outside)).is_err(), "directory");
        assert!(paths.check_attachment_path(&s(&outside.join("fehlt.pdf"))).is_err());
        assert!(paths.check_attachment_path(&s(&paths.settings_path)).is_err(), "app data");
        assert!(paths
            .check_attachment_path(&s(&outside.join("..").join("outside").join("Bericht.pdf")))
            .is_err());
        #[cfg(windows)]
        {
            assert!(paths.check_attachment_path(r"\\server\share\x.pdf").is_err());
            assert!(paths.check_attachment_path(&format!(r"\\?\{}", s(&file))).is_err());
            assert!(paths.check_attachment_path(r"\\.\PhysicalDrive0").is_err());
        }

        let _ = fs::remove_dir_all(base);
    }
}
