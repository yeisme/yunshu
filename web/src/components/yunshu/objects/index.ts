/**
 * UI-SYSTEM-V4 器物层（objects）：每个业务模块的「主角器物」共用这一套引擎与六材体系。
 * 规范见 spec/UI-SYSTEM-V4.md §1–§2。
 */
export { ObjectDeck, type DeckFaceContext, type ObjectDeckProps } from "./ObjectDeck";
export { GhostDeck, type GhostDeckProps } from "./GhostDeck";
export { FlipCard, type FlipCardProps } from "./FlipCard";
export { AmbientGlow, type AmbientGlowHandle, type AmbientGlowProps } from "./AmbientGlow";
export { ObjectSurface, type LinenCoverTone, type ObjectMaterial, type ObjectSurfaceProps } from "./ObjectSurface";
export { useIdleMotion, type IdleMotionOptions } from "./useIdleMotion";
export { initialDeckGeometry, measureDeck, type DeckLayout, type DeckShape } from "./deck-geometry";
export {
  clamp,
  createScrubChannel,
  dateLabel,
  useScrubGesture,
  type AnimateToOptions,
  type ScrubChannel,
  type ScrubFrame,
} from "./scrub-channel";
export { RubberStamp as Stamp } from "@/components/yunshu/motion/MotionPrimitives";
