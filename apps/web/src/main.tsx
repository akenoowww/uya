import { createRoot } from "react-dom/client";
import "./tokens.css";
import "@mantine/core/styles.layer.css";
import "@mantine/spotlight/styles.layer.css";
import "./styles.css";
import "./agentControls.css";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root.");
createRoot(root).render(<App />);
