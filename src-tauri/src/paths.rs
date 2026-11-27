use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
    pub db_path: PathBuf,
    pub tokens_dir: PathBuf,
    pub attachments_dir: PathBuf,
    pub google_client_config: PathBuf,
    pub settings_path: PathBuf,
}

impl AppPaths {
    pub fn new(custom_root: Option<PathBuf>) -> Result<Self, String> {
        let root = match custom_root {
            Some(r) => r,
            None => dirs::data_local_dir()
                .ok_or_else(|| "LOCALAPPDATA nicht gefunden".to_string())?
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
            root,
        })
    }
}
