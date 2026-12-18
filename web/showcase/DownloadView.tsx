import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpRight, Check, Copy } from "lucide-react";
import { assetUrl, release } from "./navigation";

const mac = "yunshu-1.0.0.dmg";
const windows = "yunshu-1.0.0-windows-amd64-setup.exe";
const tarball = (arch: string) => `yunshu-1.0.0-linux-${arch}.tar.gz`;

export function preferredDownload(ua = typeof navigator === "undefined" ? "" : navigator.userAgent) {
  if (!/Mobile|Android|iPad|iPhone/i.test(ua)) {
    if (/Macintosh/i.test(ua)) return { label: "下载 macOS 版 · v1.0.0", url: assetUrl(mac) };
    if (/Windows.*(?:Win64|x64|WOW64)/i.test(ua))
      return { label: "下载 Windows 版 · v1.0.0", url: assetUrl(windows) };
    if (/Linux/i.test(ua) && /x86_64|aarch64|arm64/i.test(ua)) {
      return {
        label: "下载 Linux 版 · v1.0.0",
        url: assetUrl(tarball(/x86_64/i.test(ua) ? "amd64" : "arm64")),
      };
    }
  }
  return { label: "下载云枢 v1.0.0", url: "#/download" };
}

function Asset({ name, label }: { name: string; label?: string }) {
  return (
    <a className="file-link" href={assetUrl(name)} title={name}>
      <span>{label ?? name}</span>
      <ArrowDownToLine />
    </a>
  );
}
export type CopyCommandStatus = "copied" | "selected";
export interface CopyCommandDeps {
  clipboard?: { writeText: (text: string) => Promise<void> };
  getSelection?: () => Selection | null;
  createRange?: () => Range;
  execCommand?: (command: string) => boolean;
}

export async function copyCommandText(
  command: string,
  codeEl: HTMLElement | null,
  deps: CopyCommandDeps = {},
): Promise<CopyCommandStatus> {
  const clipboard = deps.clipboard ?? (typeof navigator !== "undefined" ? navigator.clipboard : undefined);
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(command);
      return "copied";
    } catch {
      // Continue with the selection-based fallback below.
    }
  }

  if (codeEl) {
    const getSelection = deps.getSelection ?? (() => window.getSelection());
    const createRange = deps.createRange ?? (() => document.createRange());
    const selection = getSelection();
    if (selection) {
      const range = createRange();
      range.selectNodeContents(codeEl);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  const execCommand = deps.execCommand ?? ((name: string) => document.execCommand(name));
  return execCommand("copy") ? "copied" : "selected";
}

function CopyCommand({ command }: { command: string }) {
  const [status, setStatus] = useState("");
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  const showCopied = () => {
    setStatus("已复制");
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
      setStatus("");
    }, 2000);
  };
  return (
    <div className="copy-command">
      <code ref={codeRef}>{command}</code>
      <button
        aria-label={"复制命令 " + command}
        title="复制命令"
        onClick={async () => {
          const result = await copyCommandText(command, codeRef.current);
          if (result === "copied") showCopied();
          else setStatus("已选中命令，请按 Ctrl/Cmd+C 复制");
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
      <span className={status.startsWith("已选中") ? "copy-status-fallback" : undefined} role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
export function DownloadView() {
  const [arch, setArch] = useState("amd64");
  const tar = tarball(arch);
  return (
    <>
      <header className="page-intro">
        <h1>
          下载云枢 <small>v1.0.0</small>
        </h1>
        <p>桌面应用、原生 CLI 与 Stdio MCP。账本以 SQLite 单文件保存在本机。</p>
      </header>
      <div className="download-grid">
        <section>
          <h2>macOS</h2>
          <p>Universal · Apple Silicon 与 Intel</p>
          <Asset name={mac} label="磁盘映像 .dmg" />
          <Asset name="yunshu-1.0.0.app.zip" label="应用压缩包 .app.zip" />
          <Asset name="yunshu-darwin-universal" />
          <Asset name="yunshu-mcp-darwin-universal" />
          <h3>首次打开</h3>
          <p>将云枢拖入「应用程序」。核对校验和后，若提示无法验证开发者，可清除隔离标记。</p>
          <CopyCommand command="xattr -cr /Applications/云枢.app" />
        </section>
        <section>
          <h2>Linux</h2>
          <div className="arch-picker" role="group" aria-label="Linux 架构">
            {["amd64", "arm64"].map((a) => (
              <button key={a} aria-pressed={a === arch} onClick={() => setArch(a)}>
                {a}
              </button>
            ))}
          </div>
          <Asset name={tar} label=".tar.gz（含 install.sh）" />
          <Asset name={`yunshu_1.0.0_${arch}.deb`} label="Debian / Ubuntu · .deb" />
          <Asset
            name={`yunshu-1.0.0-1.${arch === "amd64" ? "x86_64" : "aarch64"}.rpm`}
            label="Fedora / RHEL · .rpm"
          />
          <Asset name={`PKGBUILD-${arch}`} label="Arch Linux · PKGBUILD" />
          <Asset name={`yunshu-linux-${arch}`} />
          <Asset name={`yunshu-mcp-linux-${arch}`} />
          <h3>解压安装</h3>
          <CopyCommand command={`tar -xzf ${tar} install.sh && ./install.sh ${tar}`} />
        </section>
        <section>
          <h2>Windows</h2>
          <p>x64 · 安装版与便携版</p>
          <Asset name={windows} label="安装程序 .exe" />
          <Asset name="yunshu-windows-amd64.zip" label="便携压缩包 .zip" />
          <h3>首次启动</h3>
          <p>若 SmartScreen 提醒，请先核对校验和，再选择「更多信息」和「仍要运行」。</p>
          <h3>本地账本</h3>
          <code>{String.raw`%APPDATA%\Yunshu\yunshu.db`}</code>
        </section>
      </div>
      <section className="exhibit">
        <div>
          <h2>校验与许可</h2>
          <p>Go 构建使用 CGO_ENABLED=0，界面字体随包分发。</p>
        </div>
        <div>
          <Asset name="SHA256SUMS.txt" />
          <Asset name="THIRD_PARTY_FONT_LICENSES.md" />
          <CopyCommand command="shasum -a 256 -c SHA256SUMS.txt --ignore-missing" />
          <a className="file-link" href={release}>
            GitHub 发行说明 <ArrowUpRight />
          </a>
        </div>
      </section>
    </>
  );
}
