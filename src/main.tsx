import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import DashboardApp from "./DashboardApp";
import "./styles.css";

async function renderApp() {
  const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
  let label: string;

  if (!runtimeWindow.__TAURI_INTERNALS__) {
    // Browser preview only: default to the dashboard.
    label = "main";
  } else {
    try {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      label = getCurrentWebviewWindow().label;
    } catch (error) {
      // Do not guess: rendering the dashboard inside the 420x140 overlay
      // window (or vice versa) produces a broken layout. Show the error.
      console.error("Could not determine the current window", error);
      ReactDOM.createRoot(document.getElementById("root")!).render(
        <React.StrictMode>
          <div style={{ padding: 16, fontFamily: "sans-serif", fontSize: 13 }}>
            Kaizflow could not determine which window this is. Please restart the app.
          </div>
        </React.StrictMode>,
      );
      return;
    }
  }

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {label === "overlay" ? <App /> : <DashboardApp />}
    </React.StrictMode>,
  );
}

void renderApp();
