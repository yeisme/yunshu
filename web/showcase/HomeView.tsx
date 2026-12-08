import { ArrowDownToLine, ArrowRight, ArrowUpRight } from "lucide-react";
import { featured } from "./fixtures/subscriptions";
import { TicketViewer } from "./PassesView";
import { preferredDownload } from "./DownloadView";

const index = [
  ["passes", "票根与卡包", "同日扣费、外币订阅与五张账户卡"],
  ["charts", "原生 SVG 图表", "从九十天的房租尖峰，看到一周的消费节律"],
  ["planning", "日历与规划", "逐日查看收支，算一算提前还贷能省多少利息"],
  ["agent", "Agent 审阅与连接", "用四个键核对流水，逐笔查看审计记录"],
  ["download", "下载云枢", "macOS、Linux 与 Windows 安装包"],
] as const;
export function HomeView() {
  const download = preferredDownload();
  return (
    <>
      <section className="hero">
        <div>
          <h1>
            把账本留在
            <br />
            自己电脑里，
            <br />
            <span>把琐事交给 AI Agent</span>
          </h1>
          <p>账户、订阅和每一笔流水，都保存在本机的 SQLite 文件中。Agent 整理单据，你来核对入账。</p>
          <div className="hero-actions">
            <a className="primary-action" href={download.url}>
              <ArrowDownToLine />
              {download.label}
            </a>
            <a href="#/passes">
              翻阅票根 <ArrowRight />
            </a>
          </div>
        </div>
        <figure className="hero-deck">
          <figcaption>
            <span>近期订阅</span>
            <span>12 月</span>
          </figcaption>
          <TicketViewer tickets={featured} />
        </figure>
      </section>
      <dl className="spec-strip">
        {[
          ["0.56 ms", "5 万条金额筛选 · 热查提速 1,526×"],
          ["68 工具", "Stdio MCP 与原生 CLI"],
          ["int64 整数分", "SQLite 与 SHA-256 审计链"],
          ["847 KiB", "原生 SVG · 非字体前端产物 gzip"],
        ].map(([value, label]) => (
          <div key={value}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <section className="exhibit home-index">
        <div>
          <h2>翻开展厅</h2>
        </div>
        <div>
          {index.map(([path, name, note]) => (
            <a href={"#/" + path} key={path}>
              <strong>{name}</strong>
              <span>{note}</span>
              <ArrowUpRight />
            </a>
          ))}
        </div>
      </section>
    </>
  );
}
