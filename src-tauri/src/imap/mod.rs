//! Plain mail accounts (IMAP for receiving, SMTP for sending), next to the Google path.

pub mod connect;
pub mod folders;
pub mod parse;
pub mod sync;

#[cfg(test)]
mod greenmail_tests;
