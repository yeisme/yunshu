import { posterSize, type PosterContent } from "./review-poster";
import stationeryUrl from "@/assets/yunshu-stationery.webp";
import machineUrl from "@/assets/yunshu-register.webp";

const serif = '"Yunshu Noto Serif SC", "Songti SC", serif';
const sans = '"Inter", "PingFang SC", sans-serif';
const mono = '"JetBrains Mono", monospace';

export async function drawReviewPoster(data: PosterContent): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const { width, height } = posterSize(data);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("图片画布不可用");
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue("--print-" + name).trim();
  const ink = token("ink"), dim = token("muted"), paper = token("paper");
  const activeDay = token("active-day"), futureDay = token("future-day");
  if (!paper || !ink) throw new Error("未能读取账单纸色");
  await Promise.allSettled([document.fonts.load("700 54px " + serif, "云枢月度账单"),
    document.fonts.load("600 36px " + sans), document.fonts.load("500 32px " + mono)]);
  const text = (str: string | number, x: number, y: number, size: number, opts: {
    face?: string; weight?: number; color?: string; max?: number; right?: boolean; center?: boolean;
  } = {}) => {
    ctx.fillStyle = opts.color ?? ink;
    ctx.font = `${opts.weight ?? 500} ${size}px ${opts.face ?? sans}`;
    ctx.textAlign = opts.right ? "right" : opts.center ? "center" : "left";
    ctx.fillText(String(str), x, y, opts.max ?? 920);
  };
  const box = (x: number, y: number, w: number, h: number, fill: string, radius = 0) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  };
  const line = (y: number, dotted = false) => {
    ctx.beginPath();
    ctx.setLineDash(dotted ? [9, 10] : []);
    ctx.strokeStyle = dotted ? token("rule") : ink;
    ctx.lineWidth = 2;
    ctx.moveTo(76, y); ctx.lineTo(1004, y); ctx.stroke();
  };
  const code = (x: number, y: number) => {
    // Decorative pattern, independent of the date and of every ledger field.
    for (let i = 0; i < 34; i++) {
      const w = [3, 7, 4, 2, 5, 3, 2, 9][i % 8]!;
      box(x, y, w, 48, ink);
      x += w + (i % 3 === 0 ? 5 : 3);
    }
  };
  box(0, 0, width, height, paper);
  const grain = document.createElement("canvas");
  grain.width = grain.height = 193;
  const g = grain.getContext("2d");
  if (g && document.documentElement.dataset.paper !== "off") {
    g.fillStyle = token("grain");
    // Reproducible dither, independent of ledger fields. A quadratic pattern
    // on a small tile makes visible vertical bands when exported at 1080 px.
    let seed = 109;
    for (let y = 0; y < grain.height; y++) {
      for (let x = 0; x < grain.width; x++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        if (seed < 880000000) g.fillRect(x, y, 1, 1);
      }
    }
    const grainFill = ctx.createPattern(grain, "repeat");
    if (grainFill) { ctx.fillStyle = grainFill; ctx.fillRect(0, 0, width, height); }
  }
  text("云枢", 76, 107, 45, { weight: 700, face: serif });
  text(data.kind === "month" ? "月度账册" : "单日账单", 193, 104, 30, { color: dim });
  text(data.date.replaceAll("-", "."), 1004, 105, 34, { face: mono, right: true });
  line(142);
  if (data.kind === "month") {
    const machine = new Image();
    machine.src = machineUrl;
    try {
      await machine.decode();
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(machine, 630, 166, 420, 420);
      ctx.restore();
    } catch {
      text(data.date.slice(5), 980, 435, 225, { face: serif, right: true, color: token("band") });
    }
    text(Number(data.date.slice(5)) + " 月收支", 74, 266, 76, { face: serif, weight: 700 });
    text("净支出", 78, 366, 32, { color: dim });
    text(data.net, 74, 461, 76, { weight: 700, max: 550 });
    text(data.count + " 笔支出及退款", 78, 530, 29, { color: dim });
    box(76, 601, 928, 155, token("band"), 32);
    [["收入", data.income], ["退款", data.refund], ["收支结余", data.balance]].forEach(([key, word], i) => {
      const x = 112 + i * 304;
      text(key!, x, 660, 27, { color: token("band-label") });
      text(word!, x, 714, 39, { color: paper, weight: 600, max: 246 });
    });
    text("记账日历", 76, 851, 39, { weight: 700, face: serif });
    text(data.masked ? "常记分类" : "支出分类", 626, 851, 39, { weight: 700, face: serif });
    const offset = (new Date(data.date + "-01T00:00:00Z").getUTCDay() + 6) % 7;
    Array.from("一二三四五六日").forEach((name, i) => text(name, 102 + i * 68, 921, 21, { center: true, color: dim }));
    data.days.forEach((kind, i) => {
      const x = 76 + ((i + offset) % 7) * 68, y = 944 + Math.floor((i + offset) / 7) * 50;
      if (kind === "active") box(x, y, 52, 42, activeDay, 12);
      text(kind === "gap" ? "·" : i + 1, x + 26, y + 30, 23, { center: true, face: mono, color: kind === "future" ? futureDay : ink });
    });
    data.categories.forEach((c, i) => {
      const y = 932 + i * 64;
      text(c.name, 626, y, 28, { max: 155 });
      text(data.masked ? c.count + " 笔" : c.amount, 1004, y, 28, { right: true, max: 205 });
    });
    if (!data.categories.length) text("暂无分类记录", 626, 938, 27, { color: dim });
    text(`有收支 ${data.active} 天  ·  最长连续 ${data.longest} 天`, 76, 1284, 27, { color: dim });
  } else {
    const printer = new Image();
    printer.src = stationeryUrl;
    try {
      await printer.decode();
      const side = printer.naturalWidth / 2;
      ctx.drawImage(printer, side, side, side, side, 75, 161, 170, 170);
    } catch {
      // The statement must remain printable even if a local illustration is unavailable.
    }
    const weekday = "日一二三四五六"[new Date(data.date + "T00:00:00Z").getUTCDay()];
    text("单日净支出", 540, 228, 38, { face: serif, center: true, weight: 700 });
    text(data.net, 540, 349, 94, { center: true, weight: 700, max: 570 });
    text(`星期${weekday}  ·  全日 ${data.total} 笔记录` + (data.pages > 1 ? `    ${data.page + 1} / ${data.pages}` : ""), 540, 414, 30, { center: true, color: dim });
    line(475, true);
    if (data.total) {
      text("分类", 76, 534, 26, { color: dim });
      text("类型 / 状态", 351, 534, 26, { color: dim });
      text("原币金额", 1004, 534, 26, { right: true, color: dim });
    }
    data.rows.forEach(({ name, amount, type, hint }, i) => {
      const y = 618 + 84 * i;
      text(name, 76, y, 36, { weight: 600 });
      text([type, hint].filter(Boolean).join(" · "), 351, y, 28, { color: hint ? token("mark") : dim });
      text(amount, 1004, y, 37, { right: true, face: mono, max: 360 });
    });
    if (!data.total) text(data.covered ? "当日无流水" : "来源未覆盖", 540, 618, 36, { center: true, color: dim });
    line(height - 370, true);
    [["当日收入", data.income], ["退款", data.refund], ["收支结余", data.balance]].forEach(([key, word], i) => {
      text(key!, 76, height - 303 + i * 64, 31, { color: dim });
      text(word!, 1004, height - 303 + i * 64, 36, { face: mono, right: true });
    });
  }
  line(height - 123);
  code(76, height - 91);
  const note = data.note || (data.kind === "month" ? `截至 ${data.until}  ·  覆盖 ${data.covered} 天` : data.covered ? "退款已抵扣支出" : "来源未完整覆盖");
  text(note, 1004, height - 59, 25, { right: true, color: dim, max: 610 });
  // Actual transparent perforations, including in the downloaded PNG.
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = ink;
  for (let x = 15; x < width; x += 30) {
    ctx.beginPath(); ctx.arc(x, height, 11, 0, Math.PI * 2); ctx.fill();
    if (data.kind === "day") { ctx.beginPath(); ctx.arc(x, 0, 11, 0, Math.PI * 2); ctx.fill(); }
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    canvas.width = canvas.height = 1;
    if (blob) resolve(blob);
    else reject(new Error("无法生成图片"));
  }, "image/png"));
}
