(() => {
  "use strict";

  const root = document.documentElement;
  const toastEl = document.getElementById("toast");
  let toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2200);
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast(successMsg || "已复制到剪贴板");
      return true;
    } catch {
      showToast("复制失败，请手动选中复制");
      return false;
    }
  }

  /* ==================== 1. 界面实拍数据 ==================== */
  const SCENES = {
    recurring: {
      route: "云枢.app · #/recurring · 3D 订阅票根与周期决策",
      title: "周期与目标 · 品牌全卡 3D 订阅票根",
      desc: "OKLCH 无障碍品牌渐变、物理半圆票根缺口与撕裂虚线、同日多订阅聚簇芯片、26 帧物理弹簧跳转动画与宽屏滚动决策流。",
      highlights: ["实体票根缺口 & 撕裂线", "26 帧弹簧动画标尺", "同日多订阅 ×3 聚簇"],
      light: "assets/hero-recurring-light.jpg",
      dark: "assets/hero-recurring-dark.jpg",
      defaultMode: "dark",
    },
    ledger: {
      route: "云枢.app · #/ledger · 90 天智能断轴日支出",
      title: "流水账本 · 90 天零留白智能断轴图表",
      desc: "纯原生 SVG 100% 满高填充，大额房租自动断轴并标注斜线断口与峰值徽标，支持「断轴缩放 | 原比例」一键切换，零 ECharts 依赖。",
      highlights: ["100% 满高零留白 SVG", "大额房租智能断轴", "50K 流水 0.56ms 检索"],
      light: "assets/hero-ledger-light.jpg",
      dark: "assets/hero-ledger-dark.jpg",
      defaultMode: "light",
    },
    agents: {
      route: "云枢.app · #/agents · Agent 与连接枢纽",
      title: "Agent 与连接 · 68 工具 MCP + 原生 CLI 枢纽",
      desc: "14 日写入/调用柱图、Argon2id 密钥保险箱、R/D/C 分级鉴权与一键全局熔断，内置 macOS | Windows 跨平台一键接入模板。",
      highlights: ["macOS | Windows 一键切换", "R / D / C 权限防线", "14 日可观测性看板"],
      light: "assets/hero-agents-light.jpg",
      dark: "assets/hero-agents-dark.jpg",
      defaultMode: "light",
    },
    overview: {
      route: "云枢.app · #/overview · 个人财富驾驶舱",
      title: "财务总览 · 零依赖原生 SVG 驾驶舱",
      desc: "一屏聚合本月收支净流、100% 来源覆盖环、智能断轴日支出与待人类审阅队列，键盘 J / K / C / X 极速清零待确认流水。",
      highlights: ["100% 来源覆盖缺口提示", "待审队列键盘快批", "隔离演示沙盒秒级切换"],
      light: "assets/hero-overview-dark.jpg",
      dark: "assets/hero-overview-dark.jpg",
      defaultMode: "dark",
    },
    planning: {
      route: "云枢.app · #/planning · 月度现金流瀑布与归因",
      title: "规划与工具 · 月度现金流瀑布与帕累托归因",
      desc: "实时月度现金流瀑布、消费偏离提醒、帕累托核心支出集中度分析，以及多目标资金池统筹与 360 期房贷/分期试算。",
      highlights: ["实时月度现金流瀑布", "帕累托核心支出归因", "360 期房贷 / 目标试算"],
      light: "assets/hero-planning-light.jpg",
      dark: "assets/hero-planning-light.jpg",
      defaultMode: "light",
    },
    accounts: {
      route: "云枢.app · #/accounts · 净值曲线与磨砂浮窗",
      title: "账户与净值 · 零频闪边缘防裁切磨砂浮窗",
      desc: "净值曲线、多资产类别堆叠与多币种敞口视图。全站图表悬浮提示采用边缘防裁切玻璃浮窗，实现 0px 布局位移。",
      highlights: ["0px 位移磨砂浮窗", "多币种原币 + 锁定汇率", "int64 整数分精度口径"],
      light: "assets/hero-accounts-hover.jpg",
      dark: "assets/hero-accounts-hover.jpg",
      defaultMode: "light",
    },
    settings: {
      route: "云枢.app · #/settings · macOS 原生明暗与离线字体",
      title: "偏好设置 · 原生窗体缩略图与 5 套离线商用字体",
      desc: "跟随系统 / 温润宣纸浅色 / 深邃石墨炭黑主题，自定义 WCAG AA 强调色，内置 5 套 SIL OFL 1.1 离线商用字体，零外部 CDN。",
      highlights: ["5 套离线 SIL OFL 字体", "WCAG AA 强调色板", ".ysarchive.zip 离线归档"],
      light: "assets/hero-settings-dark.jpg",
      dark: "assets/hero-settings-dark.jpg",
      defaultMode: "dark",
    },
  };

  let activeScene = "recurring";
  let stageMode = "dark";

  const stageImg = document.getElementById("stage-image");
  const stageRouteText = document.getElementById("stage-route-text");
  const stageTitle = document.getElementById("stage-title");
  const stageDesc = document.getElementById("stage-desc");
  const stageHighlights = document.getElementById("stage-highlights");
  const stageModeLight = document.getElementById("stage-mode-light");
  const stageModeDark = document.getElementById("stage-mode-dark");
  const stageTabs = Array.from(document.querySelectorAll(".stage-tab"));

  function renderStage(swapEffect) {
    const scene = SCENES[activeScene];
    if (!scene || !stageImg) return;
    const hasPair = scene.light !== scene.dark;
    const effectiveMode = hasPair ? stageMode : scene.defaultMode;
    const targetSrc = effectiveMode === "light" ? scene.light : scene.dark;

    if (stageModeLight && stageModeDark) {
      stageModeLight.classList.toggle("is-active", effectiveMode === "light");
      stageModeLight.setAttribute("aria-pressed", String(effectiveMode === "light"));
      stageModeDark.classList.toggle("is-active", effectiveMode === "dark");
      stageModeDark.setAttribute("aria-pressed", String(effectiveMode === "dark"));
    }

    stageTabs.forEach((tab) => {
      const active = tab.dataset.scene === activeScene;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    if (stageRouteText) stageRouteText.textContent = scene.route;
    if (stageTitle) stageTitle.textContent = scene.title;
    if (stageDesc) stageDesc.textContent = scene.desc;
    if (stageHighlights) {
      stageHighlights.innerHTML = scene.highlights.map((item) => `<li>${item}</li>`).join("");
    }

    if (stageImg.getAttribute("src") !== targetSrc) {
      if (swapEffect) stageImg.classList.add("is-swapping");
      stageImg.src = targetSrc;
      stageImg.alt = `${scene.title}（${effectiveMode === "dark" ? "深色" : "浅色"}实拍）`;
      const finish = () => stageImg.classList.remove("is-swapping");
      if (stageImg.complete) {
        requestAnimationFrame(finish);
      } else {
        stageImg.addEventListener("load", finish, { once: true });
        stageImg.addEventListener("error", finish, { once: true });
      }
    }
  }

  stageTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeScene = tab.dataset.scene || "recurring";
      const scene = SCENES[activeScene];
      if (scene && scene.light === scene.dark) {
        stageMode = scene.defaultMode;
      }
      renderStage(true);
    });
  });

  if (stageModeLight) {
    stageModeLight.addEventListener("click", () => {
      stageMode = "light";
      if (SCENES[activeScene].light === SCENES[activeScene].dark) {
        showToast("该页面展示为精选单主题实拍，切换「3D 订阅票根 / 90 天流水 / Agent」可对比明暗双版");
      }
      renderStage(true);
    });
  }
  if (stageModeDark) {
    stageModeDark.addEventListener("click", () => {
      stageMode = "dark";
      if (SCENES[activeScene].light === SCENES[activeScene].dark) {
        showToast("该页面展示为精选单主题实拍，切换「3D 订阅票根 / 90 天流水 / Agent」可对比明暗双版");
      }
      renderStage(true);
    });
  }

  /* ==================== 2. 全局浅色 / 深色主题切换 ==================== */
  const themeToggle = document.getElementById("theme-toggle");
  const themeLabel = document.getElementById("theme-label");

  function syncThemeUI(theme) {
    root.setAttribute("data-theme", theme);
    if (themeLabel) {
      themeLabel.textContent = theme === "dark" ? "石墨深色" : "宣纸浅色";
    }
  }

  syncThemeUI(root.getAttribute("data-theme") === "dark" ? "dark" : "light");

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      syncThemeUI(next);
      try {
        localStorage.setItem("yunshu-site-theme", next);
      } catch {}
      if (SCENES[activeScene].light !== SCENES[activeScene].dark) {
        stageMode = next;
        renderStage(true);
      }
    });
  }

  /* ==================== 3. Lightbox 高清大图预览 ==================== */
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxRoute = document.getElementById("lightbox-route");
  const lightboxClose = document.getElementById("lightbox-close");
  const lightboxBackdrop = document.getElementById("lightbox-backdrop");
  const zoomBtn = document.getElementById("stage-zoom-btn");

  function openLightbox() {
    if (!lightbox || !lightboxImg || !stageImg) return;
    const scene = SCENES[activeScene];
    lightboxImg.src = stageImg.src;
    lightboxImg.alt = stageImg.alt;
    if (lightboxTitle && scene) lightboxTitle.textContent = scene.title;
    if (lightboxRoute && scene) lightboxRoute.textContent = scene.route;
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
    if (lightboxClose) lightboxClose.focus();
  }

  function closeLightbox() {
    if (!lightbox || lightbox.hidden) return;
    lightbox.hidden = true;
    document.body.style.overflow = "";
    if (zoomBtn) zoomBtn.focus();
  }

  if (zoomBtn) zoomBtn.addEventListener("click", openLightbox);
  if (stageImg) {
    stageImg.style.cursor = "zoom-in";
    stageImg.addEventListener("click", openLightbox);
  }
  if (lightboxClose) lightboxClose.addEventListener("click", closeLightbox);
  if (lightboxBackdrop) lightboxBackdrop.addEventListener("click", closeLightbox);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeLightbox();
  });

  /* ==================== 4. 体验工坊 01：3D 品牌订阅票根舞台 ==================== */
  const PASSES = [
    {
      name: "Netflix",
      glyph: "N",
      cycle: "月付 · 家庭 4K 方案",
      price: "¥78.00",
      unit: "/月",
      badges: ["月付", "涨价首期"],
      note: "较上期 +¥10.00",
      day: 12,
      dayLabel: "12月12日 · 距续费 4 天",
      annual: "年化预计 ¥936 · 自动识别涨价波动",
      bg: "linear-gradient(135deg, #991b1b 0%, #3b0a12 100%)",
      accent: "#ef4444",
      cardFootLeft: "招商银行信用卡 **** 4821",
      cardFootRight: "下次扣款 12/12",
    },
    {
      name: "中国联通",
      glyph: "联",
      cycle: "月付 · 5G 畅爽套餐",
      price: "¥59.00",
      unit: "/月",
      badges: ["月付", "同日 2/3"],
      note: "同日 3 项聚簇扣款",
      day: 6,
      dayLabel: "12月6日 · 同日 3 项聚簇扣款",
      annual: "年化预计 ¥708 · 归入同日集中提醒",
      bg: "linear-gradient(135deg, #c81e1e 0%, #5b1116 100%)",
      accent: "#e11d48",
      cardFootLeft: "微信自动扣费 · 账单稳定",
      cardFootRight: "每月 6 日",
    },
    {
      name: "ChatGPT Plus",
      glyph: "AI",
      cycle: "月付 · 美元原币锁定汇率",
      price: "$20.00",
      unit: "/月",
      badges: ["USD 原币", "工具效率"],
      note: "折合 ≈ ¥145.00",
      day: 15,
      dayLabel: "12月15日 · 自动汇率折算 CNY",
      annual: "年化预计 ¥1,740 · 原币/本位币双口径记账",
      bg: "linear-gradient(135deg, #0f766e 0%, #0b2f35 100%)",
      accent: "#10b981",
      cardFootLeft: "全币种 Visa **** 9012",
      cardFootRight: "每月 15 日",
    },
    {
      name: "腾讯云轻量",
      glyph: "云",
      cycle: "按量 + 月付 · 云端节点",
      price: "¥45.00",
      unit: "/月",
      badges: ["同日 3/3", "金额不定"],
      note: "近 3 期均值 ¥44.20",
      day: 6,
      dayLabel: "12月6日 · 与中国联通同日聚簇",
      annual: "年化预计 ¥540 · 浮动金额自动待审提醒",
      bg: "linear-gradient(135deg, #0055c2 0%, #0d2247 100%)",
      accent: "#2563eb",
      cardFootLeft: "支付宝免密 · 开发者基础设施",
      cardFootRight: "每月 6 日",
    },
    {
      name: "iCloud+ 2TB",
      glyph: "☁",
      cycle: "月付 · 家庭云盘与备份",
      price: "¥68.00",
      unit: "/月",
      badges: ["月付", "家庭共享"],
      note: "已连续订阅 26 期",
      day: 18,
      dayLabel: "12月18日 · 稳定订阅项",
      annual: "年化预计 ¥816 · 零波动稳定扣款",
      bg: "linear-gradient(135deg, #334155 0%, #111827 100%)",
      accent: "#3b82f6",
      cardFootLeft: "Apple Pay · 自动入待审",
      cardFootRight: "每月 18 日",
    },
  ];

  let deckIndex = 0;
  const deckCardsEl = document.getElementById("deck-cards");
  const deckDotsEl = document.getElementById("deck-dots");
  const deckCounterEl = document.getElementById("deck-counter");
  const deckRulerLabelEl = document.getElementById("deck-ruler-label");
  const deckRulerNeedleEl = document.getElementById("deck-ruler-needle");
  const deckAnnualEl = document.getElementById("deck-annual");
  const deckStageEl = document.getElementById("deck-stage");
  const deckPrevBtn = document.getElementById("deck-prev");
  const deckNextBtn = document.getElementById("deck-next");

  function buildDeck() {
    if (!deckCardsEl || !deckDotsEl) return;
    deckCardsEl.innerHTML = "";
    deckDotsEl.innerHTML = "";

    PASSES.forEach((pass, idx) => {
      const card = document.createElement("div");
      card.className = "ticket-pass";
      card.style.background = pass.bg;
      card.dataset.index = String(idx);
      card.innerHTML = `
        <div class="ticket-top">
          <div class="ticket-brand">
            <span class="ticket-glyph" aria-hidden="true">${pass.glyph}</span>
            <div>
              <div class="ticket-name">${pass.name}</div>
              <div class="ticket-cycle">${pass.cycle}</div>
            </div>
          </div>
          <div class="ticket-badges">
            ${pass.badges.map((b) => `<span class="ticket-pill">${b}</span>`).join("")}
          </div>
        </div>
        <div class="ticket-amount-row">
          <div class="ticket-price tabular">${pass.price}<small>${pass.unit}</small></div>
          <span class="ticket-note">${pass.note}</span>
        </div>
        <div class="ticket-tear tabular">
          <span>${pass.cardFootLeft}</span>
          <span>${pass.cardFootRight}</span>
        </div>
      `;
      card.addEventListener("click", () => {
        if (idx !== deckIndex) {
          deckIndex = idx;
          updateDeck();
        }
      });
      deckCardsEl.appendChild(card);

      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "deck-dot";
      dot.setAttribute("role", "tab");
      dot.setAttribute("aria-label", `切换到 ${pass.name}`);
      dot.style.setProperty("--dot-accent", pass.accent);
      dot.addEventListener("click", () => {
        deckIndex = idx;
        updateDeck();
      });
      deckDotsEl.appendChild(dot);
    });

    updateDeck();
  }

  function updateDeck() {
    if (!deckCardsEl || !deckDotsEl) return;
    const cards = Array.from(deckCardsEl.children);
    const dots = Array.from(deckDotsEl.children);
    const total = PASSES.length;

    cards.forEach((card, idx) => {
      let delta = idx - deckIndex;
      if (delta > total / 2) delta -= total;
      if (delta < -total / 2) delta += total;

      const abs = Math.abs(delta);
      const translateX = delta * 116;
      const rotateY = delta * -16;
      const scale = abs === 0 ? 1 : abs === 1 ? 0.87 : 0.74;
      const opacity = abs === 0 ? 1 : abs === 1 ? 0.62 : 0;

      card.classList.toggle("is-center", abs === 0);
      card.style.transform = `perspective(960px) translateX(${translateX}px) scale(${scale}) rotateY(${rotateY}deg)`;
      card.style.opacity = String(opacity);
      card.style.zIndex = String(10 - abs);
      card.style.pointerEvents = abs <= 1 ? "auto" : "none";
      card.setAttribute("aria-hidden", String(abs !== 0));
    });

    dots.forEach((dot, idx) => {
      const active = idx === deckIndex;
      dot.classList.toggle("is-active", active);
      dot.setAttribute("aria-selected", String(active));
    });

    const activePass = PASSES[deckIndex];
    if (deckCounterEl) deckCounterEl.textContent = `${deckIndex + 1} / ${total}`;
    if (deckRulerLabelEl) deckRulerLabelEl.textContent = activePass.dayLabel;
    if (deckAnnualEl) deckAnnualEl.textContent = activePass.annual;
    if (deckRulerNeedleEl) {
      const pct = Math.max(4, Math.min(96, ((activePass.day - 1) / 29) * 100));
      deckRulerNeedleEl.style.left = `${pct.toFixed(1)}%`;
      deckRulerNeedleEl.style.backgroundColor = activePass.accent;
    }
  }

  function stepDeck(delta) {
    deckIndex = (deckIndex + delta + PASSES.length) % PASSES.length;
    updateDeck();
  }

  if (deckPrevBtn) deckPrevBtn.addEventListener("click", () => stepDeck(-1));
  if (deckNextBtn) deckNextBtn.addEventListener("click", () => stepDeck(1));
  if (deckStageEl) {
    deckStageEl.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepDeck(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepDeck(1);
      }
    });
  }

  /* ==================== 5. 体验工坊 02：Agent 记账审批闭环模拟器 ==================== */
  const SCENARIOS = {
    coffee: {
      sourceLabel: "飞书 + DeepSeek CLI 提取结构化指令",
      permBadge: "权限: ys_cli_... (D 级草稿)",
      command: `yunshu ledger add \\
  --amount-minor 3850 --currency CNY --direction expense \\
  --merchant "星巴克" --account "微信支付" \\
  --occurred-at "2026-12-08T12:30:00+08:00"`,
      merchant: "星巴克 · 餐饮咖啡",
      meta: "微信支付 · 2026-12-08 12:30 (Asia/Shanghai) · amount_minor=3850",
      evidence: "附带远程小票归档（Go SSRF 防护校验通过，已落盘本地）",
      amount: "-¥38.50",
      hash: "sha256:9f4c2a8b1d70e3f6c9a5e12b8a37d904c61f84b2e17d... (FTS5 索引 0.56ms 可查)",
    },
    cloud: {
      sourceLabel: "Claude Desktop MCP (ledger_create_draft)",
      permBadge: "权限: ys_mcp_... (D 级草稿)",
      command: `{
  "tool": "ledger_create_draft",
  "arguments": {
    "amount_minor": 29800,
    "currency": "CNY",
    "merchant": "阿里云计算",
    "attach_url": "https://billing.example/invoice-1208.pdf",
    "attach_mode": "archive"
  }
}`,
      merchant: "阿里云计算 · 开发者基础设施",
      meta: "支付宝 · 2026-12-08 15:10 (Asia/Shanghai) · amount_minor=29800",
      evidence: "发票 PDF 已通过 --mode archive 安全拉取并计算 SHA-256 指纹",
      amount: "-¥298.00",
      hash: "sha256:4d18e0b9c2fa7180c5e41983f72a61b0e8d39a1c44b0... (电子发票已归档)",
    },
    travel: {
      sourceLabel: "Codex CLI 多币种账单提取 (原币 + 结算汇率)",
      permBadge: "权限: ys_mcp_... (D 级草稿)",
      command: `yunshu ledger add \\
  --amount-minor 4800 --currency JPY --direction expense \\
  --settlement-currency CNY --fx-rate "0.0478" \\
  --merchant "秋叶原电器店" --account "招行全币种卡"`,
      merchant: "秋叶原电器店 · 跨境消费",
      meta: "招行全币种卡 · 原币 4,800 JPY × 0.0478 ≈ ¥229.44 · int64 无损精度",
      evidence: "已锁定交易日汇率快照（无二次浮点重算漂移）",
      amount: "-¥229.44",
      hash: "sha256:7b31a9e6f042c8d1b5a7302e9f14c6a8d2e5f19077c3... (多币种总账已更新)",
    },
  };

  let activeScenario = "coffee";
  let confirmedCount = 128;
  const scenarioState = { coffee: "pending", cloud: "pending", travel: "pending" };

  const simChips = Array.from(document.querySelectorAll(".sim-chip"));
  const simSourceLabel = document.getElementById("sim-source-label");
  const simPermBadge = document.getElementById("sim-perm-badge");
  const simCommand = document.getElementById("sim-command");
  const simMerchant = document.getElementById("sim-merchant");
  const simMeta = document.getElementById("sim-meta");
  const simEvidenceText = document.getElementById("sim-evidence-text");
  const simAmount = document.getElementById("sim-amount");
  const simStatusPill = document.getElementById("sim-status-pill");
  const simReviewBox = document.getElementById("sim-review-box");
  const simAuditHash = document.getElementById("sim-audit-hash");
  const simConfirmBtn = document.getElementById("sim-confirm-btn");
  const simRejectBtn = document.getElementById("sim-reject-btn");
  const simResetBtn = document.getElementById("sim-reset-btn");
  const simConfirmedCount = document.getElementById("sim-confirmed-count");

  function renderScenario() {
    const sc = SCENARIOS[activeScenario];
    const st = scenarioState[activeScenario];
    if (!sc) return;

    simChips.forEach((chip) => {
      chip.classList.toggle("is-active", chip.dataset.scenario === activeScenario);
    });

    if (simSourceLabel) simSourceLabel.textContent = sc.sourceLabel;
    if (simPermBadge) simPermBadge.textContent = sc.permBadge;
    if (simCommand) simCommand.textContent = sc.command;
    if (simMerchant) simMerchant.textContent = sc.merchant;
    if (simMeta) simMeta.textContent = sc.meta;
    if (simEvidenceText) simEvidenceText.textContent = sc.evidence;
    if (simAmount) simAmount.textContent = sc.amount;
    if (simConfirmedCount) simConfirmedCount.textContent = `已确认落账：${confirmedCount} 笔`;

    if (simReviewBox) {
      simReviewBox.classList.toggle("is-confirmed", st === "confirmed");
      simReviewBox.classList.toggle("is-rejected", st === "rejected");
    }

    if (simStatusPill) {
      simStatusPill.className = "status-pill";
      if (st === "confirmed") {
        simStatusPill.classList.add("status-confirmed");
        simStatusPill.textContent = "confirmed · 已入账";
      } else if (st === "rejected") {
        simStatusPill.classList.add("status-rejected");
        simStatusPill.textContent = "rejected · 已驳回";
      } else {
        simStatusPill.classList.add("status-pending");
        simStatusPill.textContent = "pending · 待核对";
      }
    }

    if (simConfirmBtn) simConfirmBtn.hidden = st !== "pending";
    if (simRejectBtn) simRejectBtn.hidden = st !== "pending";
    if (simResetBtn) simResetBtn.hidden = st === "pending";

    if (simAuditHash) {
      if (st === "confirmed") {
        simAuditHash.textContent = sc.hash;
      } else if (st === "rejected") {
        simAuditHash.textContent = "已标记驳回并记入 audit_events，原始报表与净值零污染。";
      } else {
        simAuditHash.textContent = "等待人工确认后写入 audit_events (SHA-256)...";
      }
    }
  }

  simChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      activeScenario = chip.dataset.scenario || "coffee";
      renderScenario();
    });
  });

  if (simConfirmBtn) {
    simConfirmBtn.addEventListener("click", () => {
      if (scenarioState[activeScenario] === "pending") {
        scenarioState[activeScenario] = "confirmed";
        confirmedCount += 1;
        renderScenario();
        showToast("已确认入账 · SHA-256 审计哈希已追加");
      }
    });
  }

  if (simRejectBtn) {
    simRejectBtn.addEventListener("click", () => {
      if (scenarioState[activeScenario] === "pending") {
        scenarioState[activeScenario] = "rejected";
        renderScenario();
        showToast("已驳回该 Agent 草稿 · 正式账本保持纯净");
      }
    });
  }

  if (simResetBtn) {
    simResetBtn.addEventListener("click", () => {
      if (scenarioState[activeScenario] === "confirmed") {
        confirmedCount = Math.max(128, confirmedCount - 1);
      }
      scenarioState[activeScenario] = "pending";
      renderScenario();
    });
  }

  /* ==================== 6. 50,000 条真实账目压测可视化 ==================== */
  const BENCHMARKS = [
    {
      code: 'SearchFast(">500")',
      label: "18,085 条大额过滤",
      beforeMs: 848.34,
      afterMs: 0.56,
      speedup: 1526,
      speedupLabel: "1,526×",
      latencyLabel: "0.56 ms",
      beforeLabel: "848.34 ms",
      note: "覆盖索引 idx_ledger_occurred_amt",
      speedPct: 100,
      latencyPct: 98,
    },
    {
      code: 'SearchFast("阿里云")',
      label: "223 条全文检索",
      beforeMs: 89.64,
      afterMs: 0.60,
      speedup: 148.4,
      speedupLabel: "148.4×",
      latencyLabel: "0.60 ms",
      beforeLabel: "89.64 ms",
      note: "SQLite FTS5 Trigram 中文模糊索引",
      speedPct: 76,
      latencyPct: 96,
    },
    {
      code: 'SearchFast("星巴克")',
      label: "672 条高频商户检索",
      beforeMs: 70.28,
      afterMs: 0.84,
      speedup: 83.4,
      speedupLabel: "83.4×",
      latencyLabel: "0.84 ms",
      beforeLabel: "70.28 ms",
      note: "FTS5 Trigram 全文索引直出",
      speedPct: 65,
      latencyPct: 92,
    },
    {
      code: 'CalendarMonth("2026-11")',
      label: "30 天消费热力聚合",
      beforeMs: 48.82,
      afterMs: 0.69,
      speedup: 71.4,
      speedupLabel: "71.4×",
      latencyLabel: "0.69 ms",
      beforeLabel: "48.82 ms",
      note: "覆盖索引单次分组聚合",
      speedPct: 60,
      latencyPct: 94,
    },
    {
      code: "40K 流水 200 页分页",
      label: "全量深度翻页遍历",
      beforeMs: 15823,
      afterMs: 670.6,
      speedup: 23.6,
      speedupLabel: "23.6×",
      latencyLabel: "670.6 ms",
      beforeLabel: "15,823 ms",
      note: "消除 200 次 TEMP B-TREE 临时排序",
      speedPct: 44,
      latencyPct: 68,
    },
    {
      code: "SubscriptionForecastFast",
      label: "周期订阅预测直查",
      beforeMs: null,
      afterMs: 0.038,
      speedup: null,
      speedupLabel: "38 µs 热响应",
      latencyLabel: "0.038 ms",
      beforeLabel: "零流水扫描",
      note: "直读周期规则索引，微秒级返回",
      speedPct: 92,
      latencyPct: 100,
    },
  ];

  let benchMode = "speedup";
  const benchPanel = document.getElementById("bench-panel");
  const benchModeBtns = Array.from(document.querySelectorAll("[data-bench-mode]"));

  function renderBenchmarks() {
    if (!benchPanel) return;
    benchModeBtns.forEach((btn) => {
      const active = btn.dataset.benchMode === benchMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    benchPanel.innerHTML = BENCHMARKS.map((item) => {
      const pct = benchMode === "speedup" ? item.speedPct : item.latencyPct;
      const valueHtml =
        benchMode === "speedup"
          ? `<span class="bench-before">${item.beforeLabel}</span>${item.speedupLabel}`
          : `<span class="bench-before">${item.beforeLabel}</span>${item.latencyLabel}`;
      return `
        <div class="bench-row">
          <div class="bench-row-top">
            <span class="bench-name"><code>${item.code}</code> · ${item.label}</span>
            <span class="bench-stat tabular">${valueHtml}</span>
          </div>
          <div class="bench-track" aria-hidden="true">
            <div class="bench-bar" style="width: ${pct}%"></div>
          </div>
          <div class="bench-note">${item.note}</div>
        </div>
      `;
    }).join("");
  }

  benchModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      benchMode = btn.dataset.benchMode || "speedup";
      renderBenchmarks();
    });
  });

  /* ==================== 7. AI Agent 3 分钟接入配置台 ==================== */
  const TEMPLATES = {
    claude: {
      macos: {
        file: "claude_desktop_config.json / .mcp.json (macOS)",
        code: `{
  "mcpServers": {
    "yunshu": {
      "command": "/Applications/云枢.app/Contents/MacOS/yunshu-mcp",
      "args": ["--db", "~/Library/Application Support/Yunshu/yunshu.db"],
      "env": {
        "YUNSHU_AGENT_KEY": "<在云枢「Agent 与连接」签发的 ys_mcp_... 密钥>"
      }
    }
  }
}`,
      },
      windows: {
        file: "%APPDATA%\\Claude\\claude_desktop_config.json (Windows)",
        code: `{
  "mcpServers": {
    "yunshu": {
      "command": "C:\\\\Program Files\\\\Yunshu\\\\yunshu-mcp.exe",
      "args": ["--db", "%APPDATA%\\\\Yunshu\\\\yunshu.db"],
      "env": {
        "YUNSHU_AGENT_KEY": "<在云枢「Agent 与连接」签发的 ys_mcp_... 密钥>"
      }
    }
  }
}`,
      },
    },
    codex: {
      macos: {
        file: "macOS Terminal · 一行注册 Codex MCP",
        code: `codex mcp add yunshu \\
  --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \\
  ~/.local/bin/yunshu-mcp \\
  --db "~/Library/Application Support/Yunshu/yunshu.db"`,
      },
      windows: {
        file: "Windows PowerShell · 一行注册 Codex MCP",
        code: `codex mcp add yunshu \`
  --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \`
  "C:\\Program Files\\Yunshu\\yunshu-mcp.exe" \`
  --db "$env:APPDATA\\Yunshu\\yunshu.db"`,
      },
    },
    feishu: {
      macos: {
        file: "macOS / Linux Shell · 飞书 + DeepSeek 自动记账与票据归档",
        code: `export YUNSHU_AGENT_KEY="<ys_cli_...>"

# 1. 写入待审阅队列（纯整数分 3850 = ¥38.50，不绕过人类确认）
yunshu ledger add \\
  --amount-minor 3850 --currency CNY --direction expense \\
  --merchant "星巴克" --occurred-at "2026-12-08T12:30:00+08:00" \\
  --note "飞书消息 · DeepSeek 结构化提取"

# 2. 附挂远程票据链接并经 Go SSRF 防护自动落盘归档
yunshu ledger attach \\
  --entry "<返回的 entry_id>" \\
  --url "https://files.example.com/receipts/2026-12-08.jpg" \\
  --mode archive --role receipt`,
      },
      windows: {
        file: "Windows PowerShell · 飞书 + DeepSeek 自动记账与票据归档",
        code: `$env:YUNSHU_AGENT_KEY = "<ys_cli_...>"

# 1. 写入待审阅队列（纯整数分 3850 = ¥38.50，不绕过人类确认）
yunshu-cli.exe ledger add \`
  --amount-minor 3850 --currency CNY --direction expense \`
  --merchant "星巴克" --occurred-at "2026-12-08T12:30:00+08:00" \`
  --note "飞书消息 · DeepSeek 结构化提取"

# 2. 附挂远程票据链接并经 Go SSRF 防护自动落盘归档
yunshu-cli.exe ledger attach \`
  --entry "<返回的 entry_id>" \`
  --url "https://files.example.com/receipts/2026-12-08.jpg" \`
  --mode archive --role receipt`,
      },
    },
  };

  function detectVisitorOS() {
    const ua = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
    if (ua.includes("mac") || ua.includes("darwin")) return "macos";
    if (ua.includes("win")) return "windows";
    return "macos";
  }

  let activeClient = "claude";
  let activeOS = detectVisitorOS();

  const connectTabs = Array.from(document.querySelectorAll(".connect-tab"));
  const osBtns = Array.from(document.querySelectorAll("[data-os]"));
  const connectFileHint = document.getElementById("connect-file-hint");
  const connectCodeBlock = document.getElementById("connect-code-block");
  const connectCopyBtn = document.getElementById("connect-copy-btn");
  const connectCopyLabel = document.getElementById("connect-copy-label");

  function renderConnect() {
    const entry = TEMPLATES[activeClient]?.[activeOS];
    if (!entry) return;
    connectTabs.forEach((tab) => {
      const active = tab.dataset.client === activeClient;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    osBtns.forEach((btn) => {
      const active = btn.dataset.os === activeOS;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    if (connectFileHint) connectFileHint.textContent = entry.file;
    if (connectCodeBlock) connectCodeBlock.textContent = entry.code;
  }

  connectTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeClient = tab.dataset.client || "claude";
      renderConnect();
    });
  });

  osBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeOS = btn.dataset.os === "windows" ? "windows" : "macos";
      renderConnect();
    });
  });

  if (connectCopyBtn) {
    connectCopyBtn.addEventListener("click", async () => {
      const text = connectCodeBlock ? connectCodeBlock.textContent || "" : "";
      const ok = await copyText(text, "已复制 Agent 接入模板");
      if (ok && connectCopyLabel) {
        connectCopyLabel.textContent = "已复制 ✓";
        setTimeout(() => {
          connectCopyLabel.textContent = "复制配置";
        }, 1800);
      }
    });
  }

  /* ==================== 8. OS 自适应下载高亮 & 快捷复制 ==================== */
  const heroDlLabel = document.getElementById("hero-download-label");
  const dlMac = document.getElementById("dl-card-macos");
  const dlWin = document.getElementById("dl-card-windows");

  if (activeOS === "windows") {
    if (heroDlLabel) heroDlLabel.textContent = "下载 Windows v2.3.0";
    if (dlWin) dlWin.classList.add("is-recommended");
  } else {
    if (heroDlLabel) heroDlLabel.textContent = "下载 macOS v2.3.0";
    if (dlMac) dlMac.classList.add("is-recommended");
  }

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.getAttribute("data-copy") || "";
      copyText(val, "命令已复制，可直接粘贴到终端执行");
    });
  });

  /* ==================== 初始化 ==================== */
  renderStage(false);
  buildDeck();
  renderScenario();
  renderBenchmarks();
  renderConnect();
})();
