import { Download, ShieldCheck, Database, Scale } from "@/lib/ink-icons";
import { FileCheck2, Type } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { YunshuMark } from "@/components/yunshu/YunshuMark";
import { cn } from "@/lib/utils";

export const YUNSHU_COMMERCIAL_VERSION = "1.1.0";

export interface BundledFontLicenseEntry {
  readonly id: "inter" | "jetbrains-mono" | "noto-sans-sc" | "lxgw-wenkai" | "noto-serif-sc";
  readonly family: string;
  readonly chineseName?: string;
  readonly version: string;
  readonly license: string;
  readonly weights: string;
  readonly copyright: string;
  readonly note: string;
}

export const BUNDLED_FONT_LICENSES: readonly BundledFontLicenseEntry[] = [
  {
    id: "inter",
    family: "Inter",
    version: "v4.1",
    license: "SIL OFL 1.1",
    weights: "400 / 500 / 600 / 700",
    copyright: "Copyright (c) 2016 The Inter Project Authors",
    note: "用于西文界面、等宽数字和货币符号。",
  },
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono",
    version: "v2.304",
    license: "SIL OFL 1.1",
    weights: "400 / 500 / 600",
    copyright: "Copyright 2020 The JetBrains Mono Project Authors",
    note: "用于配置、数据库结构和审计编号。",
  },
  {
    id: "noto-sans-sc",
    family: "Noto Sans SC",
    chineseName: "思源黑体",
    version: "v2.004",
    license: "SIL OFL 1.1",
    weights: "400 / 600（离线 3,786 常用简体字子集）",
    copyright: "Copyright 2014-2021 Adobe",
    note: "以 Noto Sans SC 名义合法商业打包分发（未使用保留字体名），本机装有完整体时自动优先命中。",
  },
  {
    id: "lxgw-wenkai",
    family: "LXGW WenKai",
    chineseName: "霞鹜文楷",
    version: "v1.530",
    license: "SIL OFL 1.1",
    weights: "400 / 500（离线 3,786 常用简体字子集）",
    copyright: "Copyright 2021-2026 LXGW; Copyright 2020 The Klee Project Authors",
    note: "遵循作者 Web 字体 WOFF2 子集附加许可打包，仅作应用内离线渲染，不作为可安装桌面字体分发。",
  },
  {
    id: "noto-serif-sc",
    family: "Noto Serif SC",
    chineseName: "思源宋体",
    version: "v2.003",
    license: "SIL OFL 1.1",
    weights: "400 / 600（离线 3,786 常用简体字子集）",
    copyright: "Copyright 2017-2024 Adobe",
    note: "用于年报和长文，未收录的字由系统字体显示。",
  },
];

const ABOUT_FACTS = [
  {
    id: "sqlite",
    icon: Database,
    title: "本机 SQLite 账本",
    detail: "账目保存在本机，可用 FTS5 搜索",
  },
  {
    id: "integer",
    icon: Scale,
    title: "整数金额",
    detail: "按最小货币单位存储，如人民币分",
  },
  {
    id: "fonts",
    icon: Type,
    title: "5 套离线字体",
    detail: "字体随应用安装，离线可用",
  },
] as const;

export interface AboutLicenseCardProps {
  version?: string;
  onExportBackup?: () => void;
  /** 仅用于测试或内联展示场景：初始直接展开授权清单区域 */
  defaultExpandLicenses?: boolean;
  className?: string;
}

function LicenseInventoryBody() {
  return (
    <div className="flex flex-col gap-3" data-testid="about-license-inventory">
      <p className="break-words text-sm leading-6 text-muted-foreground">
        5 套字体均随应用安装，遵循 SIL Open Font License 1.1。许可全文见
        {" "}<code className="break-all text-xs">THIRD_PARTY_FONT_LICENSES.md</code>。
      </p>
      <ul className="divide-y divide-border">
        {BUNDLED_FONT_LICENSES.map((font) => (
          <li
            key={font.id}
            data-testid={`license-font-${font.id}`}
            className="flex min-w-0 flex-col gap-1 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className="text-sm font-semibold text-foreground">{font.family}</span>
                {font.chineseName && (
                  <span className="text-xs text-muted-foreground">({font.chineseName})</span>
                )}
                <span className="num font-mono text-2xs text-muted-foreground">{font.version}</span>
              </div>
              <span className="text-xs text-muted-foreground">{font.license}</span>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{font.note}</p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-2xs text-muted-foreground">
              <span>字重：{font.weights}</span>
              <span className="font-mono">{font.copyright}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AboutLicenseCard({
  version = YUNSHU_COMMERCIAL_VERSION,
  onExportBackup,
  defaultExpandLicenses = false,
  className,
}: AboutLicenseCardProps) {
  return (
    <section
      data-testid="about-license-card"
      className={cn("flex flex-col gap-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <YunshuMark size="md" />
          <div className="min-w-0">
            <h3 className="flex flex-wrap items-baseline gap-2 text-base font-semibold">
              关于云枢 Yunshu
              <span data-testid="about-version-badge" className="num text-sm font-normal text-muted-foreground">v{version}</span>
            </h3>
            <p data-testid="about-platform-badge" className="text-xs leading-5 text-muted-foreground">
              macOS · Linux · Windows 本地桌面版
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onExportBackup && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="about-export-backup-btn"
              onClick={onExportBackup}
              className="max-md:h-9"
            >
              <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              导出数据备份
            </Button>
          )}
          <Dialog>
            <DialogTrigger asChild>
              <Button type="button" size="sm" variant="outline" data-testid="about-open-licenses-btn" className="max-md:h-9">
                <FileCheck2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                字体授权清单（5 套）
              </Button>
            </DialogTrigger>
            <DialogContent size="lg" className="z-[75] max-h-[85dvh] overflow-y-auto" data-testid="about-licenses-dialog">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                  <ShieldCheck className="size-4" strokeWidth={1.85} aria-hidden="true" />
                  字体授权清单
                </DialogTitle>
                <DialogDescription>云枢 Yunshu v{version} 随附的字体、作者与许可证。</DialogDescription>
              </DialogHeader>
              <LicenseInventoryBody />
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" size="sm" variant="outline">关闭</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {ABOUT_FACTS.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.id} className="flex items-start gap-2.5">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">{item.title}</p>
                <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">{item.detail}</p>
              </div>
            </div>
          );
        })}
      </div>

      {defaultExpandLicenses && <LicenseInventoryBody />}
    </section>
  );
}
