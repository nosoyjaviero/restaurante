import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import "./styles/global.css";
import "./styles/workflows.css";
import "./styles/themes.css";
import "./styles/settings.css";
import "./styles/qr-checkout.css";
import "./styles/palette.css";
import "./styles/delivery.css";

try {
  document.documentElement.dataset.theme = localStorage.getItem("mesa-theme") === "light" ? "light" : "dark";
} catch {
  document.documentElement.dataset.theme = "dark";
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
    console.error("No se pudo registrar el modo instalable de Mesa.", error);
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
