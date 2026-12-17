import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { BookOpen, Eye, EyeOff, Moon, Sun, Waves } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PrivacyProvider, usePrivacy } from "@/lib/privacy";
import { ACCENT_PRESETS, ThemeProvider, useTheme } from "@/lib/theme";
import { ShowcaseCommandPalette } from "./ShowcaseCommandPalette";
import { accentNames, repository, routes, showcaseFonts, type ShowcaseFont } from "./navigation";
import { HandDrawnInkFilter } from "@/components/yunshu/icons/HandDrawnInkFilter";

const AgentView = lazy(() => import("./AgentView").then((module) => ({ default: module.AgentView })));
const ChartsView = lazy(() => import("./ChartsView").then((module) => ({ default: module.ChartsView })));
const DownloadView = lazy(() => import("./DownloadView").then((module) => ({ default: module.DownloadView })));
const HomeView = lazy(() => import("./HomeView").then((module) => ({ default: module.HomeView })));
const PassesView = lazy(() => import("./PassesView").then((module) => ({ default: module.PassesView })));
const PlanningView = lazy(() => import("./PlanningView").then((module) => ({ default: module.PlanningView })));

function subscribe(update: () => void) {
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
}
function useRoute() {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => "#/",
  );
  return routes.find(([path]) => path === hash.slice(1)) ?? routes[0];
}

function InstrumentBar({ font, onFont }: { font: ShowcaseFont; onFont: (value: ShowcaseFont) => void }) {
  const theme = useTheme();
  const privacy = usePrivacy();
  return (
    <div className="instrument">
      <div className="instrument-inner">
        <div role="group" aria-label="画布主题">
          <BookOpen aria-hidden="true" />
          {(["light", "dark"] as const).map((choice, i) => (
            <button
              aria-pressed={theme.resolved === choice}
              key={choice}
              onClick={() => theme.setChoice(choice)}
            >
              {["宣纸浅色", "石墨深色"][i]}
            </button>
          ))}
        </div>
        <div role="group" aria-label="强调色" className="swatches">
          <span>强调色</span>
          {ACCENT_PRESETS.map(({ id, token }) => (
            <button
              key={id}
              aria-label={accentNames[id]}
              title={accentNames[id]}
              aria-pressed={theme.accent === id}
              onClick={() => theme.setAccent(id)}
            >
              <i style={{ background: token }} />
            </button>
          ))}
        </div>
        <label className="instrument-font">
          字体
          <select
            value={font}
            onChange={(event) => {
              const option = showcaseFonts.find(([id]) => id === event.target.value);
              if (option) onFont(option[0]);
            }}
          >
            {showcaseFonts.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="instrument-toggle"
          aria-label="隐私遮罩"
          aria-pressed={privacy.masked}
          onClick={privacy.toggle}
        >
          {privacy.masked ? <EyeOff /> : <Eye />} {privacy.masked ? "金额已隐藏" : "隐私遮罩"}
        </button>
        <button
          className="instrument-toggle"
          aria-label="动效手感"
          aria-pressed={theme.motion === "expressive"}
          onClick={() => theme.setMotion(theme.motion === "expressive" ? "subtle" : "expressive")}
        >
          <Waves />
          动效 · {theme.motion === "expressive" ? "弹性" : "克制"}
        </button>
      </div>
    </div>
  );
}
const views = {
  "/": HomeView,
  "/passes": PassesView,
  "/charts": ChartsView,
  "/planning": PlanningView,
  "/agent": AgentView,
  "/download": DownloadView,
};

function Shell() {
  const [path, label] = useRoute();
  const [font, setFont] = useState<ShowcaseFont>("default");
  useEffect(() => {
    // The desktop theme owns html[data-font]. The exhibit and its dialog portals inherit from body.
    document.body.dataset.font = font;
    return () => {
      delete document.body.dataset.font;
    };
  }, [font]);
  const theme = useTheme();
  useEffect(() => {
    document.title = label + " · 云枢";
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [path, label]);
  const View = views[path];
  return (
    <>
      <a
        className="skip-link"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        跳至正文
      </a>
      <header className="masthead">
        <div className="masthead-inner">
          <a className="wordmark" href="#/">
            <img src={import.meta.env.BASE_URL + "yunshu-icon.png"} width="38" height="38" alt="" />
            <strong>云枢</strong>
            <small>1.0.0</small>
          </a>
          <nav aria-label="展厅页面">
            {routes.map(([route, name]) => (
              <a key={route} href={"#" + route} aria-current={route === path ? "page" : undefined}>
                {name}
              </a>
            ))}
          </nav>
          <div className="header-tools">
            <ShowcaseCommandPalette onFont={setFont} />
            <button
              aria-label="切换明暗主题"
              onClick={() => theme.setChoice(theme.resolved === "dark" ? "light" : "dark")}
            >
              {theme.resolved === "dark" ? <Sun /> : <Moon />}
            </button>
            <a href={repository} aria-label="GitHub 仓库">
              GitHub
            </a>
          </div>
        </div>
      </header>
      <InstrumentBar font={font} onFont={setFont} />
      <main className="showcase-main" id="content" tabIndex={-1}>
      <Suspense fallback={<p className="route-loading" role="status">正在打开展厅页面…</p>}>
        <View />
      </Suspense>
      </main>
      <footer className="site-footer">
        <span>云枢 · 个人账本</span>
        <a href="#/download">发行与下载 ↗</a>
      </footer>
    </>
  );
}
export function ShowcaseApp() {
  return (
    <ThemeProvider>
      <PrivacyProvider>
        <HandDrawnInkFilter />
        <TooltipProvider>
          <Shell />
        </TooltipProvider>
      </PrivacyProvider>
    </ThemeProvider>
  );
}
