import {
  FAN_STAGE_DESKTOP,
  FAN_STAGE_MOBILE,
  FAN_STAGE_WIDE,
  computeFanScale,
  computeMobileStageGeometry,
  type FanGeometry,
} from "@/lib/motion/physics";

/**
 * 器物卡组的两种画幅（UI-SYSTEM-V3 §1.1）：
 *   portrait   竖幅：票根、持仓凭证、愿景卡（沿用订阅票根的 252×334 舞台几何）
 *   landscape  横幅：银行卡、钥匙卡、还款券、预算信封（≈ 1.58:1，接近 ISO/IEC 7810 ID-1 卡比例）
 */
export type DeckShape = "portrait" | "landscape";

const LANDSCAPE_DESKTOP: FanGeometry = { cardW: 300, cardH: 190, rotStep: 6, txStep: 92, tyQuad: 6, scaleStep: 0.08, originY: 1.6 };
const LANDSCAPE_WIDE: FanGeometry = { cardW: 340, cardH: 215, rotStep: 6.5, txStep: 116, tyQuad: 7, scaleStep: 0.085, originY: 1.6 };

/** 手机横幅卡：按舞台实际宽度流体计算，两侧露边提示左右滑。 */
function landscapeMobileGeometry(stageWidth: number): FanGeometry {
  const safeWidth = Math.max(280, stageWidth);
  const cardW = Math.round(Math.max(264, Math.min(360, safeWidth * 0.86)));
  return {
    ...FAN_STAGE_MOBILE,
    cardW,
    cardH: Math.round(cardW / 1.58),
    txStep: Math.round(cardW * 0.94),
    tyQuad: 6,
    originY: 1.5,
  };
}

/** SSR 与首帧（尚未测量宽度）使用的初始几何，保证服务端渲染的扇形姿态与客户端首帧一致。 */
export function initialDeckGeometry(shape: DeckShape): FanGeometry {
  return shape === "landscape" ? LANDSCAPE_DESKTOP : FAN_STAGE_DESKTOP;
}

export interface DeckLayout {
  mobile: boolean;
  geometry: FanGeometry;
  /** 拖动多少像素算翻一张 */
  step: number;
  scale: number;
  cardW: number;
  cardH: number;
  deckH: number;
}

/**
 * 依据舞台宽度给出卡组布局。宽度 < 480 走手机全宽轮播姿态，否则走桌面扇形姿态；
 * 非 expressive 档位收小旋转步进（subtle / reduced 不做夸张扇形）。
 */
export function measureDeck(shape: DeckShape, width: number, expressive: boolean): DeckLayout {
  const mobile = width > 0 && width < 480;
  if (mobile) {
    const preset = shape === "landscape" ? landscapeMobileGeometry(width) : computeMobileStageGeometry(width);
    return {
      mobile,
      geometry: expressive ? preset : { ...preset, rotStep: 2 },
      step: Math.max(120, preset.cardW * 0.62),
      scale: 1,
      cardW: preset.cardW,
      cardH: preset.cardH,
      deckH: Math.ceil(preset.cardH + 34),
    };
  }
  const preset =
    shape === "landscape"
      ? width >= 640
        ? LANDSCAPE_WIDE
        : LANDSCAPE_DESKTOP
      : width >= 640
        ? FAN_STAGE_WIDE
        : FAN_STAGE_DESKTOP;
  const scale = computeFanScale(width, preset, 12);
  return {
    mobile,
    geometry: expressive ? preset : { ...preset, rotStep: shape === "landscape" ? 3 : 4.5 },
    step: Math.max(84, preset.cardW * scale * 0.52),
    scale,
    cardW: preset.cardW,
    cardH: preset.cardH,
    deckH: Math.ceil((preset.cardH + 46) * scale + 20),
  };
}
