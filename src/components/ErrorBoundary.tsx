import React from "react";
import { getLang } from "../i18n";

interface Props {
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

/** Prevents an uncaught render error from stranding the desktop window on a blank screen. */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    const en = getLang() === "en";
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: 24,
          background: "#1f1f1f",
          color: "#f3f3f3",
          fontFamily: "'Segoe UI', system-ui, sans-serif",
          textAlign: "center",
        }}
      >
        <h2 style={{ margin: 0 }}>{en ? "Something went wrong" : "Etwas ist schiefgelaufen"}</h2>
        <p style={{ margin: 0, opacity: 0.78, maxWidth: 480, wordBreak: "break-word" }}>
          {this.state.error.message || String(this.state.error)}
        </p>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            style={{
              padding: "8px 16px",
              borderRadius: 6,
              border: "1px solid #555",
              background: "#2d2d2d",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            {en ? "Try again" : "Erneut versuchen"}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: "8px 16px",
              borderRadius: 6,
              border: "none",
              background: "#0f6cbd",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            {en ? "Reload XCMail" : "XCMail neu laden"}
          </button>
        </div>
      </div>
    );
  }
}
