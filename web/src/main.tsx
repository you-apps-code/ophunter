import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { DashboardApp } from "./dashboard/DashboardApp";
import "./styles/base.css";
import "./styles/tokens.css";
import "./styles/dashboard.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <DashboardApp />
    </BrowserRouter>
  </StrictMode>,
);