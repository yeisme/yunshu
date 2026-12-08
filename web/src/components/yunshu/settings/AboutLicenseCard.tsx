import { useState } from "react";
import {
  CheckCircle2,
  Database,
  Download,
  FileCheck2,
  Scale,
  ShieldCheck,
  Type,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SpatialCard } from "@/components/yunshu/spatial";
import { YunshuMark } from "@/components/yunshu/YunshuMark";
import { cn } from "@/lib/utils";

export const YUNSHU_COMMERCIAL_VERSION = "2.3.0";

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
    note: "西文界面、等宽财务数字（tabular-nums）与货币符号全量离线打包。",
  },
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono",
    version: "v2.304",
    license: "SIL OFL 1.1",
    weights: "400 / 500 / 600",
    copyright: "Copyright 2020 The JetBrains Mono Project Authors",
    note: "代码配置片段、SQLite Schema 与审计编号等宽字体，零外部 CDN。",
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
    note: "适合年报与长文复盘阅读的离线中文衬线子集，生僻字优雅回退至系统原生字体。",
  },
];

const SOVEREIGNTY_HIGHLIGHTS = [
  {
    id: "sqlite",
    icon: Database,
    title: "本机 SQLite 主权",
    detail: "单文件 WAL 存储 + FTS5 索引，零云端锁定",
  },
  {
    id: "integer",
    icon: Scale,
    title: "纯整数分会计精度",
    detail: "最小货币单位入库，杜绝浮点舍入偏差",
  },
  {
    id: "fonts",
    icon: Type,
    title: "5 套离线商用字体",
    detail: "100% SIL OFL 1.1 合规分发，零 CDN 请求",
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
      <div className="flex items-start gap-2.5 rounded-xl border border-positive/30 bg-positive-bg/50 px-3.5 py-2.5 text-xs text-foreground">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-positive" strokeWidth={1.85} aria-hidden="true" />
        <p className="leading-5">
          云枢内置的全部 5 套离线字体均遵循 <strong>SIL Open Font License 1.1 (SIL OFL 1.1)</strong>
          ，允许随商业软件离线打包、嵌入与对外销售（不单独出售字体文件），且运行时零外部 CDN 请求。完整英文许可证全文随仓库{" "}
          <code className="rounded bg-card px-1 py-0.5 font-mono text-[11px]">THIRD_PARTY_FONT_LICENSES.md</code> 附带。
        </p>
      </div>

      <ul className="divide-y divide-border-hairline rounded-xl border border-border-hairline bg-muted/20">
        {BUNDLED_FONT_LICENSES.map((font) => (
          <li
            key={font.id}
            data-testid={`license-font-${font.id}`}
            className="flex flex-col gap-1 px-3.5 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className="text-sm font-semibold text-foreground">{font.family}</span>
                {font.chineseName && (
                  <span className="text-xs text-muted-foreground">({font.chineseName})</span>
                )}
                <span className="num font-mono text-[11px] text-muted-foreground">{font.version}</span>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full border border-positive/30 bg-positive-bg px-2 py-0.5 text-[11px] font-medium text-positive">
                <ShieldCheck className="size-3 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                {font.license}
              </span>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{font.note}</p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
              <span>字重：{font.weights}</span>
              <span className="font-mono">{font.copyright}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * macOS System Settings 风格「关于云枢与商业开源授权合规」卡片：
 * - 展示版本档案、本机数据主权承诺与可选一键备份触发；
 * - 提供 Radix Dialog（z-[75]）承载 5 套离线 SIL OFL 1.1 商用字体完整合规清单。
 */
export function AboutLicenseCard({
  version = YUNSHU_COMMERCIAL_VERSION,
  onExportBackup,
  defaultExpandLicenses = false,
  className,
}: AboutLicenseCardProps) {
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <SpatialCard
      padding="default"
      data-testid="about-license-card"
      className={cn("flex flex-col gap-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border-hairline bg-muted/35">
            <YunshuMark className="size-6" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">关于云枢 Yunshu</h2>
              <span
                data-testid="about-version-badge"
                className="num inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary"
              >
                v{version}
              </span>
              <span
                data-testid="about-platform-badge"
                className="inline-flex items-center rounded-full border border-border-hairline bg-muted/45 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
              >
                macOS · Windows 离线桌面版
              </span>
            </div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              本地优先 · Agent 驱动的个人财富与复式账本工作台（SQLite 单文件离线运行）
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
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="about-open-licenses-btn"
            onClick={() => setDialogOpen(true)}
            className="max-md:h-9"
          >
            <FileCheck2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            字体授权清单（5 套）
          </Button>
        </div>
      </div>

      {/* 3 格数据主权与商业分发亮点条（扁平发丝分隔，零嵌套 Card） */}
      <div className="grid grid-cols-1 divide-y divide-border-hairline rounded-xl border border-border-hairline bg-muted/20 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {SOVEREIGNTY_HIGHLIGHTS.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.id} className="flex items-start gap-2.5 px-3.5 py-3">
              <Icon className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={1.8} aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">{item.title}</p>
                <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{item.detail}</p>
              </div>
            </div>
          );
        })}
      </div>

      {defaultExpandLicenses && <LicenseInventoryBody />}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent size="lg" className="z-[75] max-h-[85vh] overflow-y-auto" data-testid="about-licenses-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <ShieldCheck className="size-4 text-positive" strokeWidth={1.85} aria-hidden="true" />
              商用开源字体授权清单（SIL OFL 1.1）
            </DialogTitle>
            <DialogDescription className="text-xs">
              云枢 Yunshu v{version} 离线内置的 5 套商用安全字体家族与著作权声明，零外部网络请求。
            </DialogDescription>
          </DialogHeader>

          <LicenseInventoryBody />

          <DialogFooter>
            <Button type="button" size="sm" variant="outline" onClick={() => setDialogOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SpatialCard>
  );
}
