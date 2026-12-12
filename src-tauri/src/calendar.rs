use crate::i18n::tr;
use crate::models::{CalendarEvent, CalendarInfo, EventAttendee, UpsertEventRequest};
use crate::oauth::GoogleAuth;
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use reqwest::Client;
use serde_json::{json, Value};
use std::sync::Arc;

const CAL_API: &str = "https://www.googleapis.com/calendar/v3";

pub struct CalendarClient {
    http: Client,
    auth: Arc<GoogleAuth>,
}

impl CalendarClient {
    pub fn new(http: Client, auth: Arc<GoogleAuth>) -> Self {
        Self { http, auth }
    }

    pub async fn list_calendars(&self, account_id: &str) -> Result<Vec<CalendarInfo>, String> {
        let mut calendars = Vec::new();
        let mut page_token: Option<String> = None;

        loop {
            let mut url = format!("{CAL_API}/users/me/calendarList?maxResults=250");
            if let Some(ref pt) = page_token {
                url.push_str("&pageToken=");
                url.push_str(&url::form_urlencoded::byte_serialize(pt.as_bytes()).collect::<String>());
            }

            let token = self.auth.get_valid_access_token(account_id).await?;
            let resp = self.http.get(&url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                if status.as_u16() == 403 {
                    match classify_forbidden(&body) {
                        ForbiddenKind::MissingScope => {
                            return Err(format!(
                                "SCOPE_UPGRADE_REQUIRED: {}",
                                tr(
                                    "Bitte verbinde dein Google-Konto einmal neu, um Zugriff auf alle deine Kalender freizugeben.",
                                    "Please reconnect your Google account once to allow access to all your calendars.",
                                )
                            ));
                        }
                        ForbiddenKind::RateLimited => {
                            return Err(tr(
                                "Kalender: Google-Limit erreicht, bitte später erneut versuchen (403)",
                                "Calendar: Google limit reached, please try again later (403)",
                            ));
                        }
                        ForbiddenKind::Other => {}
                    }
                }
                return Err(format!(
                    "{} ({status}): {}",
                    tr("CalendarList Fehler", "CalendarList error"),
                    body.chars().take(180).collect::<String>()
                ));
            }

            let json: Value = resp.json().await.map_err(|e| e.to_string())?;
            for item in json["items"].as_array().into_iter().flatten() {
                let id = item["id"].as_str().unwrap_or("").to_string();
                if id.is_empty() {
                    continue;
                }
                let is_primary = item["primary"].as_bool().unwrap_or(false);
                let summary = item["summaryOverride"]
                    .as_str()
                    .or_else(|| item["summary"].as_str())
                    .unwrap_or(&id)
                    .to_string();
                let color_hex = item["backgroundColor"]
                    .as_str()
                    .unwrap_or("#0f6cbd")
                    .to_string();
                let is_visible = item["selected"].as_bool().unwrap_or(true);

                calendars.push(CalendarInfo {
                    id,
                    account_id: account_id.to_string(),
                    summary,
                    color_hex,
                    is_primary,
                    is_visible,
                });
            }

            page_token = json["nextPageToken"].as_str().map(|s| s.to_string());
            if page_token.is_none() {
                break;
            }
        }

        Ok(calendars)
    }

    /// Fetches every event of one calendar inside the sync window (90 days back, 365 ahead).
    /// The result is the complete set for that window, so callers can prune local events
    /// that are missing from it (Google does not report deletions without showDeleted).
    pub async fn sync_events_for_calendar(
        &self,
        account_id: &str,
        calendar_id: &str,
    ) -> Result<CalendarSyncBatch, String> {
        let mut events = Vec::new();
        let mut deleted = Vec::new();
        let mut page_token: Option<String> = None;

        let window_start = Utc::now() - chrono::Duration::days(90);
        let window_end = Utc::now() + chrono::Duration::days(365);
        let min = window_start.to_rfc3339();
        let max = window_end.to_rfc3339();
        let encoded_cal: String = url::form_urlencoded::byte_serialize(calendar_id.as_bytes()).collect();

        loop {
            let mut url = format!(
                "{CAL_API}/calendars/{encoded_cal}/events?maxResults=250&singleEvents=true&orderBy=startTime&timeMin={}&timeMax={}",
                url::form_urlencoded::byte_serialize(min.as_bytes()).collect::<String>(),
                url::form_urlencoded::byte_serialize(max.as_bytes()).collect::<String>()
            );
            if let Some(ref pt) = page_token {
                url.push_str("&pageToken=");
                url.push_str(&url::form_urlencoded::byte_serialize(pt.as_bytes()).collect::<String>());
            }

            let token = self.auth.get_valid_access_token(account_id).await?;
            let resp = self.http.get(&url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(format!(
                    "{} ({status}): {}",
                    tr("Calendar API Fehler", "Calendar API error"),
                    body.chars().take(180).collect::<String>()
                ));
            }
            let json: Value = resp.json().await.map_err(|e| e.to_string())?;

            for item in json["items"].as_array().into_iter().flatten() {
                let id = item["id"].as_str().unwrap_or("");
                if item["status"].as_str() == Some("cancelled") {
                    if !id.is_empty() {
                        deleted.push(id.to_string());
                    }
                    continue;
                }
                if let Some(ev) = parse_event(account_id, calendar_id, item) {
                    events.push(ev);
                }
            }

            page_token = json["nextPageToken"].as_str().map(|s| s.to_string());
            if page_token.is_none() {
                break;
            }
        }

        Ok(CalendarSyncBatch {
            events,
            deleted,
            window_start_ms: window_start.timestamp_millis(),
            window_end_ms: window_end.timestamp_millis(),
        })
    }

    async fn get_event(&self, account_id: &str, root: &str, event_id: &str) -> Result<Value, String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let encoded_id: String = url::form_urlencoded::byte_serialize(event_id.as_bytes()).collect();
        let resp = self
            .http
            .get(format!("{root}/{encoded_id}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("{} ({})", tr("Termin konnte nicht geladen werden", "Couldn't load the event"), resp.status()));
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Creates an event (POST) or edits one (PATCH). Edits only send the fields the editor
    /// controls, so reminders, conferencing, colours, attachments, attendee responses and
    /// custom recurrence rules that XCMail does not show are preserved.
    pub async fn upsert_event(&self, req: &UpsertEventRequest) -> Result<CalendarEvent, String> {
        let cal_id = req.calendar_id.as_deref().filter(|s| !s.is_empty()).unwrap_or("primary");
        let encoded_cal: String = url::form_urlencoded::byte_serialize(cal_id.as_bytes()).collect();
        let root = format!("{CAL_API}/calendars/{encoded_cal}/events");
        let time_zone = req.time_zone.as_deref().map(str::trim).filter(|s| !s.is_empty());

        let existing = match req.event_id {
            Some(ref eid) => Some(self.get_event(&req.account_id, &root, eid).await?),
            None => None,
        };
        let is_edit = existing.is_some();

        let mut body = json!({
            "summary": req.title.trim(),
            "description": req.description,
            "location": req.location,
        });

        body["start"] = event_time(&req.start_iso, req.is_all_day, time_zone, is_edit);
        body["end"] = event_time(&req.end_iso, req.is_all_day, time_zone, is_edit);

        let wanted_attendees: Vec<String> = req
            .attendee_emails
            .iter()
            .map(|e| e.trim().to_string())
            .filter(|e| e.contains('@'))
            .collect();
        match existing {
            Some(ref ex) => {
                if let Some(atts) = merge_attendees(ex, &wanted_attendees) {
                    body["attendees"] = atts;
                }
            }
            None if !wanted_attendees.is_empty() => {
                body["attendees"] = Value::Array(wanted_attendees.iter().map(|e| json!({ "email": e })).collect());
            }
            None => {}
        }

        let wanted_freq = simple_freq(&req.recurrence);
        match existing {
            None => {
                if let Some(f) = wanted_freq {
                    body["recurrence"] = json!([format!("RRULE:FREQ={f}")]);
                }
            }
            // A single occurrence of a series has no recurrence of its own; changing the
            // series from one occurrence is not supported here, so leave it untouched.
            Some(ref ex) if ex["recurringEventId"].is_string() => {}
            Some(ref ex) => {
                let existing_rule = ex["recurrence"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
                    .find(|s| s.starts_with("RRULE:"));
                // What the editor displayed for this event (it only knows DAILY/WEEKLY/MONTHLY/YEARLY).
                let shown = existing_rule.and_then(|r| ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].into_iter().find(|f| r.contains(f)));
                if wanted_freq != shown {
                    body["recurrence"] = match wanted_freq {
                        Some(f) => json!([format!("RRULE:FREQ={f}")]),
                        None => json!([]),
                    };
                }
            }
        }

        let token = self.auth.get_valid_access_token(&req.account_id).await?;
        let resp = if let Some(ref eid) = req.event_id {
            let encoded_id: String = url::form_urlencoded::byte_serialize(eid.as_bytes()).collect();
            self.http
                .patch(format!("{root}/{encoded_id}"))
                .bearer_auth(token)
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
        } else {
            self.http
                .post(&root)
                .bearer_auth(token)
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "{} ({status}): {}",
                tr("Termin speichern fehlgeschlagen", "Saving the event failed"),
                text.chars().take(180).collect::<String>()
            ));
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        parse_event(&req.account_id, cal_id, &json).ok_or_else(|| tr("Ungültige Termin-Antwort", "Invalid event response"))
    }

    pub async fn delete_event(&self, account_id: &str, calendar_id: &str, event_id: &str) -> Result<(), String> {
        let encoded_cal: String = url::form_urlencoded::byte_serialize(calendar_id.as_bytes()).collect();
        let encoded_id: String = url::form_urlencoded::byte_serialize(event_id.as_bytes()).collect();
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .delete(format!("{CAL_API}/calendars/{encoded_cal}/events/{encoded_id}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("{} ({})", tr("Termin löschen fehlgeschlagen", "Deleting the event failed"), resp.status()));
        }
        Ok(())
    }
}

pub struct CalendarSyncBatch {
    pub events: Vec<CalendarEvent>,
    pub deleted: Vec<String>,
    pub window_start_ms: i64,
    pub window_end_ms: i64,
}

fn simple_freq(recurrence: &str) -> Option<&'static str> {
    match recurrence {
        "DAILY" => Some("DAILY"),
        "WEEKLY" => Some("WEEKLY"),
        "MONTHLY" => Some("MONTHLY"),
        "YEARLY" => Some("YEARLY"),
        _ => None,
    }
}

/// Builds an event's start/end object. Timed events carry the user's IANA time zone, which
/// Google requires for recurring events and uses to keep series at the same local time across
/// DST changes. On PATCH the other variant is cleared explicitly, because Google merges nested
/// objects and would otherwise end up with both `date` and `dateTime`.
fn event_time(iso: &str, all_day: bool, time_zone: Option<&str>, is_patch: bool) -> Value {
    let mut obj = if all_day {
        json!({ "date": iso.get(..10).unwrap_or(iso) })
    } else {
        json!({ "dateTime": iso })
    };
    if !all_day {
        if let Some(tz) = time_zone {
            obj["timeZone"] = json!(tz);
        }
    }
    if is_patch {
        if all_day {
            obj["dateTime"] = Value::Null;
            obj["timeZone"] = Value::Null;
        } else {
            obj["date"] = Value::Null;
        }
    }
    obj
}

/// Returns the attendee list to send on an edit, or None when the set of addresses did not
/// change. Existing attendee objects are kept as they are (response status, optional flag,
/// display name); only removed addresses are dropped and new ones appended.
fn merge_attendees(existing: &Value, wanted: &[String]) -> Option<Value> {
    let current: Vec<Value> = existing["attendees"].as_array().cloned().unwrap_or_default();
    let email_of = |a: &Value| a["email"].as_str().unwrap_or("").to_lowercase();
    let current_set: std::collections::HashSet<String> = current.iter().map(email_of).collect();
    let wanted_set: std::collections::HashSet<String> = wanted.iter().map(|e| e.to_lowercase()).collect();
    if current_set == wanted_set {
        return None;
    }
    let mut merged: Vec<Value> = current.into_iter().filter(|a| wanted_set.contains(&email_of(a))).collect();
    for e in wanted {
        if !current_set.contains(&e.to_lowercase()) {
            merged.push(json!({ "email": e }));
        }
    }
    Some(Value::Array(merged))
}

#[derive(Debug, PartialEq, Eq)]
enum ForbiddenKind {
    /// The token lacks the required scope/permission: the user has to reconnect.
    MissingScope,
    /// Usage or rate limit hit: retrying later helps, reconnecting does not.
    RateLimited,
    Other,
}

/// Classifies the JSON body of a Google Calendar 403 response by its error reasons
/// (`error.errors[].reason` in the v3 format, `error.details[].reason` / `error.status`
/// in the newer google.rpc format).
fn classify_forbidden(body: &str) -> ForbiddenKind {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let err = &json["error"];
    let reasons: Vec<&str> = err["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(err["details"].as_array().into_iter().flatten())
        .filter_map(|e| e["reason"].as_str())
        .collect();
    let status = err["status"].as_str().unwrap_or("");

    const RATE_LIMIT: &[&str] = &[
        "rateLimitExceeded",
        "userRateLimitExceeded",
        "quotaExceeded",
        "dailyLimitExceeded",
        "RATE_LIMIT_EXCEEDED",
    ];
    if reasons.iter().any(|r| RATE_LIMIT.contains(r)) || status == "RESOURCE_EXHAUSTED" {
        return ForbiddenKind::RateLimited;
    }

    const MISSING_SCOPE: &[&str] = &[
        "insufficientPermissions",
        "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
        "forbidden",
    ];
    if reasons.iter().any(|r| MISSING_SCOPE.contains(r))
        || (reasons.is_empty() && status == "PERMISSION_DENIED")
    {
        return ForbiddenKind::MissingScope;
    }
    ForbiddenKind::Other
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forbidden_classification() {
        let scope = r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","errors":[{"message":"Insufficient Permission","domain":"global","reason":"insufficientPermissions"}],"status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT","domain":"googleapis.com"}]}}"#;
        assert_eq!(classify_forbidden(scope), ForbiddenKind::MissingScope);
        assert_eq!(
            classify_forbidden(r#"{"error":{"errors":[{"reason":"forbidden"}],"code":403}}"#),
            ForbiddenKind::MissingScope
        );

        let rate = r#"{"error":{"errors":[{"domain":"usageLimits","reason":"rateLimitExceeded","message":"Rate Limit Exceeded"}],"code":403,"message":"Rate Limit Exceeded"}}"#;
        assert_eq!(classify_forbidden(rate), ForbiddenKind::RateLimited);
        for reason in ["userRateLimitExceeded", "quotaExceeded"] {
            let body = format!(r#"{{"error":{{"errors":[{{"reason":"{reason}"}}],"code":403}}}}"#);
            assert_eq!(classify_forbidden(&body), ForbiddenKind::RateLimited);
        }
        // A rate-limit reason wins even if "forbidden" is present too
        assert_eq!(
            classify_forbidden(r#"{"error":{"errors":[{"reason":"forbidden"},{"reason":"userRateLimitExceeded"}]}}"#),
            ForbiddenKind::RateLimited
        );

        assert_eq!(classify_forbidden(""), ForbiddenKind::Other);
        assert_eq!(
            classify_forbidden(r#"{"error":{"errors":[{"reason":"accessNotConfigured"}],"code":403}}"#),
            ForbiddenKind::Other
        );
    }

    #[test]
    fn attendees_unchanged_are_not_sent() {
        let ex = json!({ "attendees": [{ "email": "A@x.de", "responseStatus": "accepted" }] });
        assert_eq!(merge_attendees(&ex, &["a@x.de".to_string()]), None);
    }

    #[test]
    fn attendee_responses_survive_adding_someone() {
        let ex = json!({ "attendees": [
            { "email": "a@x.de", "responseStatus": "accepted" },
            { "email": "b@x.de", "responseStatus": "declined" }
        ]});
        let merged = merge_attendees(&ex, &["a@x.de".to_string(), "c@x.de".to_string()]).unwrap();
        assert_eq!(
            merged,
            json!([{ "email": "a@x.de", "responseStatus": "accepted" }, { "email": "c@x.de" }])
        );
    }

    #[test]
    fn event_time_variants() {
        assert_eq!(
            event_time("2026-12-01T09:00:00.000Z", false, Some("Europe/Berlin"), false),
            json!({ "dateTime": "2026-12-01T09:00:00.000Z", "timeZone": "Europe/Berlin" })
        );
        assert_eq!(
            event_time("2026-12-01", true, Some("Europe/Berlin"), true),
            json!({ "date": "2026-12-01", "dateTime": null, "timeZone": null })
        );
        assert_eq!(
            event_time("2026-12-01T09:00:00.000Z", false, None, true),
            json!({ "dateTime": "2026-12-01T09:00:00.000Z", "date": null })
        );
    }
}

fn parse_event(account_id: &str, calendar_id: &str, item: &Value) -> Option<CalendarEvent> {
    let id = item["id"].as_str()?.to_string();
    let start_obj = &item["start"];
    let end_obj = &item["end"];

    let (start_ms, end_ms, is_all_day) = if let Some(dt) = start_obj["dateTime"].as_str() {
        let s = DateTime::parse_from_rfc3339(dt).ok()?.timestamp_millis();
        let e = end_obj["dateTime"]
            .as_str()
            .and_then(|v| DateTime::parse_from_rfc3339(v).ok())
            .map(|d| d.timestamp_millis())
            .unwrap_or(s + 3_600_000);
        (s, e, false)
    } else if let Some(d) = start_obj["date"].as_str() {
        let sd = NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?;
        let s = Utc.from_utc_datetime(&sd.and_hms_opt(0, 0, 0)?).timestamp_millis();
        let e = end_obj["date"]
            .as_str()
            .and_then(|v| NaiveDate::parse_from_str(v, "%Y-%m-%d").ok())
            .and_then(|ed| ed.and_hms_opt(0, 0, 0))
            .map(|dt| Utc.from_utc_datetime(&dt).timestamp_millis())
            .unwrap_or(s + 86_400_000);
        (s, e, true)
    } else {
        return None;
    };

    let attendees = item["attendees"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let email = a["email"].as_str()?.to_string();
                    Some(EventAttendee {
                        email,
                        display_name: a["displayName"].as_str().map(|s| s.to_string()),
                        response_status: a["responseStatus"].as_str().unwrap_or("needsAction").to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let recurrence_rule = item["recurrence"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    Some(CalendarEvent {
        id,
        account_id: account_id.to_string(),
        calendar_id: calendar_id.to_string(),
        title: item["summary"].as_str().map(str::to_string).unwrap_or_else(|| tr("(Ohne Titel)", "(No title)")),
        description: item["description"].as_str().unwrap_or("").to_string(),
        location: item["location"].as_str().unwrap_or("").to_string(),
        start_unix_ms: start_ms,
        end_unix_ms: end_ms,
        is_all_day,
        attendees,
        recurrence_rule,
        status: item["status"].as_str().unwrap_or("confirmed").to_string(),
    })
}
