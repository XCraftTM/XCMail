import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { NotificationsProvider } from "./components/Notifications";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <NotificationsProvider>
        <App />
      </NotificationsProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
