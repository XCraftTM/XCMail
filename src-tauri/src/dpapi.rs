use crate::models::OAuthToken;
use crate::paths::AppPaths;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;

pub struct TokenStore {
    tokens_dir: PathBuf,
}

impl TokenStore {
    pub fn new(paths: &AppPaths) -> Self {
        Self {
            tokens_dir: paths.tokens_dir.clone(),
        }
    }

    fn file_stem(&self, account_id: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(account_id.as_bytes());
        let hash = hasher.finalize();
        hash.iter().take(12).map(|b| format!("{:02x}", b)).collect()
    }

    fn token_path(&self, account_id: &str) -> PathBuf {
        self.tokens_dir.join(format!("{}.token", self.file_stem(account_id)))
    }

    /// Password of a plain mail account (IMAP/SMTP), next to the tokens and just as encrypted.
    fn password_path(&self, account_id: &str) -> PathBuf {
        self.tokens_dir.join(format!("{}.secret", self.file_stem(account_id)))
    }

    /// Writes encrypted bytes atomically (temp file + rename), so a crash never leaves half a file.
    fn write_protected(&self, path: &PathBuf, plain: &[u8]) -> Result<(), String> {
        fs::create_dir_all(&self.tokens_dir).map_err(|e| e.to_string())?;
        let encrypted = protect(plain)?;
        let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        fs::write(&tmp, &encrypted).map_err(|e| e.to_string())?;
        fs::rename(&tmp, path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            e.to_string()
        })
    }

    pub fn save_password(&self, account_id: &str, password: &str) -> Result<(), String> {
        self.write_protected(&self.password_path(account_id), password.as_bytes())
    }

    pub fn load_password(&self, account_id: &str) -> Result<Option<String>, String> {
        let path = self.password_path(account_id);
        if !path.exists() {
            return Ok(None);
        }
        let encrypted = fs::read(&path).map_err(|e| e.to_string())?;
        let plain = unprotect(&encrypted)?;
        String::from_utf8(plain).map(Some).map_err(|e| e.to_string())
    }

    pub fn save(&self, token: &OAuthToken) -> Result<(), String> {
        let plain = serde_json::to_vec(token).map_err(|e| e.to_string())?;
        self.write_protected(&self.token_path(&token.account_id), &plain)
    }

    pub fn load(&self, account_id: &str) -> Result<Option<OAuthToken>, String> {
        let path = self.token_path(account_id);
        if !path.exists() {
            return Ok(None);
        }
        let encrypted = fs::read(&path).map_err(|e| e.to_string())?;
        let plain = unprotect(&encrypted)?;
        let token = serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
        Ok(Some(token))
    }

    /// Removes everything stored for the account: OAuth token and mail password.
    pub fn delete(&self, account_id: &str) {
        let _ = fs::remove_file(self.token_path(account_id));
        let _ = fs::remove_file(self.password_path(account_id));
    }
}

#[cfg(windows)]
pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(crate::i18n::tr("DPAPI CryptProtectData fehlgeschlagen", "DPAPI CryptProtectData failed"));
    }

    let result = if output.pbData.is_null() || output.cbData == 0 {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() }
    };
    if !output.pbData.is_null() {
        unsafe { LocalFree(output.pbData as _) };
    }
    Ok(result)
}

#[cfg(windows)]
pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(crate::i18n::tr("DPAPI CryptUnprotectData fehlgeschlagen", "DPAPI CryptUnprotectData failed"));
    }

    let result = if output.pbData.is_null() || output.cbData == 0 {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() }
    };
    if !output.pbData.is_null() {
        unsafe { LocalFree(output.pbData as _) };
    }
    Ok(result)
}

#[cfg(not(windows))]
pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
}

#[cfg(not(windows))]
pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip_is_encrypted_and_deleted_with_the_account() {
        let dir = std::env::temp_dir().join(format!("xcmail_dpapi_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::new(Some(dir.clone())).unwrap();
        let store = TokenStore::new(&paths);

        assert_eq!(store.load_password("imap:a").unwrap(), None);
        store.save_password("imap:a", "geheim-ÄÖÜ-123").unwrap();
        assert_eq!(store.load_password("imap:a").unwrap().as_deref(), Some("geheim-ÄÖÜ-123"));

        // Not stored in plain text.
        let file = std::fs::read_dir(&paths.tokens_dir).unwrap().next().unwrap().unwrap().path();
        let raw = std::fs::read(file).unwrap();
        assert!(!raw.windows(6).any(|w| w == b"geheim"));

        store.delete("imap:a");
        assert_eq!(store.load_password("imap:a").unwrap(), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
