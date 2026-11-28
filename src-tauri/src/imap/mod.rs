//! Plain mail accounts (IMAP for receiving, SMTP for sending), next to the Google path.

pub mod actions;
pub mod connect;
pub mod discover;
pub mod folders;
pub mod parse;
pub mod smtp;
pub mod sync;

#[cfg(test)]
mod greenmail_tests;

/// For `map_err`: "<step>: <error>" with the step named in the app language.
pub(crate) fn step_err<E: std::fmt::Display>(de: &'static str, en: &'static str) -> impl Fn(E) -> String {
    move |e| format!("{}: {e}", crate::i18n::tr(de, en))
}
