import { createRoot } from "react-dom/client";
import "@/styles/fonts.css";
import "@/style.css";
import "./showcase.css";
import { ShowcaseApp } from "./ShowcaseApp";

createRoot(document.getElementById("root")!).render(<ShowcaseApp />);
