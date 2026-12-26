import { PlotDefinitions } from "@/components/yunshu/charts/PaperPlot";
import { createRoot } from "react-dom/client";
import "@/styles/fonts.css";
import "@/style.css";
import "@/styles/ledger-day.css";
import "@/styles/stationery.css";
import "@/styles/calendars.css";
import "./showcase.css";
import { ShowcaseApp } from "./ShowcaseApp";

createRoot(document.getElementById("root")!).render(<><PlotDefinitions /><ShowcaseApp /></>);
