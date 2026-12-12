use crate::i18n::tr;
use crate::models::{Contact, UpsertContactRequest};
use crate::oauth::GoogleAuth;
use reqwest::Client;
use serde_json::{json, Value};
use std::sync::Arc;

const PEOPLE_ROOT: &str = "https://people.googleapis.com/v1";
const FIELDS: &str = "names,emailAddresses,phoneNumbers,organizations,biographies";

pub struct ContactsClient {
    http: Client,
    auth: Arc<GoogleAuth>,
}

impl ContactsClient {
    pub fn new(http: Client, auth: Arc<GoogleAuth>) -> Self {
        Self { http, auth }
    }

    pub async fn sync_contacts(
        &self,
        account_id: &str,
        sync_token: Option<&str>,
    ) -> Result<(Vec<Contact>, Vec<String>, Option<String>, bool), String> {
        let mut contacts = Vec::new();
        let mut deleted = Vec::new();
        let mut page_token: Option<String> = None;
        let mut next_sync_token: Option<String> = None;

        loop {
            let mut url = format!("{PEOPLE_ROOT}/people/me/connections?personFields={FIELDS}&pageSize=200&requestSyncToken=true");
            if let Some(st) = sync_token {
                url.push_str("&syncToken=");
                url.push_str(&url::form_urlencoded::byte_serialize(st.as_bytes()).collect::<String>());
            }
            if let Some(ref pt) = page_token {
                url.push_str("&pageToken=");
                url.push_str(&url::form_urlencoded::byte_serialize(pt.as_bytes()).collect::<String>());
            }

            let token = self.auth.get_valid_access_token(account_id).await?;
            let resp = self.http.get(&url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
            let status = resp.status();
            if status.as_u16() == 410 {
                return Ok((vec![], vec![], None, true));
            }
            if !status.is_success() {
                let body = resp.text().await.unwrap_or_default();
                if sync_token.is_some() && is_expired_sync_token_error(status.as_u16(), &body) {
                    return Ok((vec![], vec![], None, true));
                }
                return Err(format!("{} ({status})", tr("People API Fehler", "People API error")));
            }
            let json: Value = resp.json().await.map_err(|e| e.to_string())?;

            for item in json["connections"].as_array().into_iter().flatten() {
                let res = item["resourceName"].as_str().unwrap_or("");
                if item["metadata"]["deleted"].as_bool() == Some(true) {
                    if !res.is_empty() {
                        deleted.push(res.to_string());
                    }
                    continue;
                }
                if let Some(c) = parse_contact(account_id, item) {
                    contacts.push(c);
                }
            }

            page_token = json["nextPageToken"].as_str().map(|s| s.to_string());
            if let Some(st) = json["nextSyncToken"].as_str() {
                next_sync_token = Some(st.to_string());
            }
            if page_token.is_none() {
                break;
            }
        }

        Ok((contacts, deleted, next_sync_token, false))
    }

    async fn get_person(&self, account_id: &str, resource_name: &str) -> Result<Value, String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .get(format!("{PEOPLE_ROOT}/{resource_name}?personFields={FIELDS}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("{} ({})", tr("Kontakt konnte nicht geladen werden", "Couldn't load the contact"), resp.status()));
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Creates a contact, or edits one. The editor shows one email, phone, organisation and
    /// note, so an edit only replaces the first entry of each list and keeps the others
    /// (work email, second phone, ...). The name is only rewritten when it was changed, so
    /// middle names and prefixes survive.
    pub async fn upsert_contact(&self, req: &UpsertContactRequest) -> Result<Contact, String> {
        let token = self.auth.get_valid_access_token(&req.account_id).await?;
        let resp = if let Some(ref res_name) = req.resource_name {
            let existing = self.get_person(&req.account_id, res_name).await?;
            let mut body = json!({
                "etag": existing["etag"],
                "emailAddresses": merge_first(&existing["emailAddresses"], "value", &req.email),
                "phoneNumbers": merge_first(&existing["phoneNumbers"], "value", &req.phone),
                "organizations": merge_first(&existing["organizations"], "name", &req.organization),
                "biographies": merge_first(&existing["biographies"], "value", &req.notes),
            });
            let mut fields = vec!["emailAddresses", "phoneNumbers", "organizations", "biographies"];
            let existing_name = existing["names"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|n| n["displayName"].as_str())
                .unwrap_or("");
            let existing_primary_email = existing["emailAddresses"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|v| v["value"].as_str())
                .unwrap_or("");
            let trimmed_name = req.display_name.trim();
            let is_unnamed_fallback = existing_name.trim().is_empty()
                && (trimmed_name.is_empty()
                    || trimmed_name == "(Unbenannt)"
                    || trimmed_name == "(Unnamed)"
                    || (!existing_primary_email.is_empty() && trimmed_name == existing_primary_email));
            if !is_unnamed_fallback && existing_name.trim() != trimmed_name {
                body["names"] = names_from_display(&req.display_name);
                fields.push("names");
            }
            self.http
                .patch(format!(
                    "{PEOPLE_ROOT}/{res_name}:updateContact?updatePersonFields={}&personFields={FIELDS}",
                    fields.join(",")
                ))
                .bearer_auth(token)
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
        } else {
            let body = json!({
                "names": names_from_display(&req.display_name),
                "emailAddresses": merge_first(&Value::Null, "value", &req.email),
                "phoneNumbers": merge_first(&Value::Null, "value", &req.phone),
                "organizations": merge_first(&Value::Null, "name", &req.organization),
                "biographies": merge_first(&Value::Null, "value", &req.notes),
            });
            self.http
                .post(format!("{PEOPLE_ROOT}/people:createContact?personFields={FIELDS}"))
                .bearer_auth(token)
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
        };

        if !resp.status().is_success() {
            return Err(format!("{} ({})", tr("Kontakt speichern fehlgeschlagen", "Saving the contact failed"), resp.status()));
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        parse_contact(&req.account_id, &json).ok_or_else(|| tr("Ungültige Kontakt-Antwort", "Invalid contact response"))
    }

    pub async fn delete_contact(&self, account_id: &str, resource_name: &str) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .delete(format!("{PEOPLE_ROOT}/{resource_name}:deleteContact"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("{} ({})", tr("Kontakt löschen fehlgeschlagen", "Deleting the contact failed"), resp.status()));
        }
        Ok(())
    }
}

/// True when a People API error response means the sync token has expired and a full
/// resync is required. Google answers this with HTTP 410, or with HTTP 400
/// (`FAILED_PRECONDITION`) whose details carry reason `EXPIRED_SYNC_TOKEN`.
fn is_expired_sync_token_error(status: u16, body: &str) -> bool {
    if status == 410 {
        return true;
    }
    if status != 400 {
        return false;
    }
    let Ok(json) = serde_json::from_str::<Value>(body) else {
        return body.contains("EXPIRED_SYNC_TOKEN") || body.contains("Sync token is expired");
    };
    let err = &json["error"];
    let reason_expired = err["details"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(err["errors"].as_array().into_iter().flatten())
        .any(|d| d["reason"].as_str() == Some("EXPIRED_SYNC_TOKEN"));
    let message_expired = err["message"]
        .as_str()
        .is_some_and(|m| m.to_ascii_lowercase().contains("sync token is expired"));
    // `FAILED_PRECONDITION` alone is not enough: it is also used for unrelated preconditions.
    reason_expired || message_expired
}

fn names_from_display(display_name: &str) -> Value {
    let trimmed = display_name.trim();
    if trimmed.is_empty() {
        return json!([]);
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() == 1 {
        return json!([{ "givenName": words[0], "familyName": "" }]);
    }
    let given = words[..words.len() - 1].join(" ");
    let family = words[words.len() - 1];
    json!([{ "givenName": given, "familyName": family }])
}

/// Sets the first entry of a People API list field (the one XCMail displays) to `new_value`,
/// keeping every other entry. An empty value removes the first entry. If the new value is
/// already present further down the list, that duplicate is removed first.
/// Read-only fields (metadata, formattedType) are stripped before sending back.
fn merge_first(existing: &Value, key: &str, new_value: &str) -> Value {
    let new_value = new_value.trim();
    let mut items: Vec<Value> = existing
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|mut v| {
            if let Some(obj) = v.as_object_mut() {
                obj.remove("metadata");
                obj.remove("formattedType");
                obj.remove("canonicalForm");
            }
            v
        })
        .collect();

    if new_value.is_empty() {
        if !items.is_empty() {
            items.remove(0);
        }
        return Value::Array(items);
    }

    if let Some(dup) = items
        .iter()
        .skip(1)
        .position(|v| v[key].as_str().is_some_and(|s| s.trim().eq_ignore_ascii_case(new_value)))
    {
        items.remove(dup + 1);
    }

    match items.first_mut() {
        Some(first) => first[key] = json!(new_value),
        None => {
            let mut entry = serde_json::Map::new();
            entry.insert(key.to_string(), json!(new_value));
            items.push(Value::Object(entry));
        }
    }
    Value::Array(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_first_keeps_other_entries() {
        let existing = json!([
            { "value": "old@home.de", "metadata": { "primary": true }, "formattedType": "Home" },
            { "value": "work@firma.de", "type": "work" }
        ]);
        let merged = merge_first(&existing, "value", "new@home.de");
        assert_eq!(
            merged,
            json!([{ "value": "new@home.de" }, { "value": "work@firma.de", "type": "work" }])
        );
    }

    #[test]
    fn merge_first_empty_removes_only_first_and_dedupes() {
        let existing = json!([{ "value": "a@x.de" }, { "value": "b@x.de" }]);
        assert_eq!(merge_first(&existing, "value", ""), json!([{ "value": "b@x.de" }]));
        assert_eq!(merge_first(&existing, "value", "B@x.de"), json!([{ "value": "B@x.de" }]));
        assert_eq!(merge_first(&Value::Null, "name", "ACME"), json!([{ "name": "ACME" }]));
        assert_eq!(merge_first(&Value::Null, "value", "  "), json!([]));
    }

    #[test]
    fn expired_sync_token_detection() {
        let expired_400 = r#"{"error":{"code":400,"message":"Sync token is expired. Clear local cache and retry call without the sync token.","status":"FAILED_PRECONDITION","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"EXPIRED_SYNC_TOKEN","domain":"people.googleapis.com"}]}}"#;
        assert!(is_expired_sync_token_error(400, expired_400));
        assert!(is_expired_sync_token_error(410, ""));
        // Reason alone, without the message
        assert!(is_expired_sync_token_error(
            400,
            r#"{"error":{"code":400,"status":"FAILED_PRECONDITION","details":[{"reason":"EXPIRED_SYNC_TOKEN"}]}}"#
        ));
        // Other 400s and other precondition failures stay errors
        assert!(!is_expired_sync_token_error(
            400,
            r#"{"error":{"code":400,"message":"Invalid personFields mask path","status":"INVALID_ARGUMENT"}}"#
        ));
        assert!(!is_expired_sync_token_error(
            400,
            r#"{"error":{"code":400,"message":"Precondition check failed.","status":"FAILED_PRECONDITION"}}"#
        ));
        assert!(!is_expired_sync_token_error(403, expired_400));
        assert!(!is_expired_sync_token_error(400, "not json"));
        assert!(is_expired_sync_token_error(400, "EXPIRED_SYNC_TOKEN"));
    }
}

fn parse_contact(account_id: &str, item: &Value) -> Option<Contact> {
    let resource_name = item["resourceName"].as_str()?.to_string();
    let emails: Vec<String> = item["emailAddresses"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v["value"].as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let phones: Vec<String> = item["phoneNumbers"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v["value"].as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let primary_email = emails.first().cloned().unwrap_or_default();
    let display_name = item["names"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|n| n["displayName"].as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| if primary_email.is_empty() { tr("(Unbenannt)", "(Unnamed)") } else { primary_email.clone() });
    let organization = item["organizations"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|o| o["name"].as_str())
        .unwrap_or("")
        .to_string();
    let notes = item["biographies"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|b| b["value"].as_str())
        .unwrap_or("")
        .to_string();
    let etag = item["etag"].as_str().unwrap_or("").to_string();
    let id = resource_name.strip_prefix("people/").unwrap_or(&resource_name).to_string();

    Some(Contact {
        id,
        account_id: account_id.to_string(),
        resource_name,
        display_name,
        primary_email,
        emails,
        phones,
        organization,
        notes,
        etag,
    })
}
