import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MotionConfig } from "motion/react";
import "./styles/globals.css";
import "./styles/console.css";
import "./styles/atlas.css";
import "./styles/workspace.css";
import "./styles/module-tasks.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user"><App /></MotionConfig>
  </React.StrictMode>
);
