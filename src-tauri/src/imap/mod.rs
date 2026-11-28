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
