import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { deckCardPose, ObjectDeck } from "./ObjectDeck";
import { createScrubChannel } from "./scrub-channel";

function renderDeck(selected: number, count: number, shape: "landscape" | "portrait") {
  const items = Array.from({ length: count }, (_, i) => i);
  return renderToStaticMarkup(
    <ThemeProvider>
      <ObjectDeck
        items={items}
        selected={selected}
        shape={shape}
        getKey={String}
        channel={createScrubChannel(items)}
        onCommit={() => {}}
        centerLabel={i => "打开卡片 " + i}
        renderFace={i => <span>卡片 {i}</span>}
      />
    </ThemeProvider>,
  );
}

describe("ObjectDeck presentation", () => {
  test("both shapes preload the drag window but show only the center and adjacent edges", () => {
    for (const shape of ["landscape", "portrait"] as const) {
      const html = renderDeck(4, 9, shape);
      const cards = html.match(/<(?:button|div) [^>]*data-deck-card[^>]*>/g) ?? [];
      expect(cards.length).toBe(7);
      expect(cards.filter(card => !card.includes(" hidden=")).length).toBe(3);
      expect(cards.filter(card => card.includes('data-peek="true"')).length).toBe(2);
      expect(cards.filter(card => card.startsWith("<button")).length).toBe(1);
      expect(html.includes("blur(")).toBe(false);
      expect(html.includes('data-nav-placement="below"')).toBe(true);
      expect(html.includes('aria-label="上一张"')).toBe(true);
      expect(html.includes('aria-label="下一张"')).toBe(true);
      for (const index of [3, 4, 5]) {
        const pose = deckCardPose(index, 4, false);
        const card = cards.find(tag => tag.includes(`data-index="${index}"`));
        expect(card?.includes(pose.transform)).toBe(true);
        expect(card?.includes(`data-side="${pose.side}"`)).toBe(true);
      }
    }
  });

  test("edges are symmetric, show only real neighbors and omit navigation for a single card", () => {
    const left = deckCardPose(0, 1, false);
    const right = deckCardPose(2, 1, false);
    expect(left.transform.replace("(-", "(")).toBe(right.transform);
    expect(left.opacity).toBe(right.opacity);
    const [, x, scale] = right.transform.match(/translate3d\(([\d.]+)%.*scale\(([\d.]+)\)/) ?? [];
    const exposedPercent = Number(x) - (1 - Number(scale)) * 50;
    expect(exposedPercent > 0 && exposedPercent < 8).toBe(true);
    expect(renderDeck(0, 6, "portrait").match(/data-peek="true"/g)?.length).toBe(1);
    expect(renderDeck(5, 6, "landscape").match(/data-peek="true"/g)?.length).toBe(1);
    const solo = renderDeck(0, 1, "landscape");
    expect(solo.includes("data-nav-placement")).toBe(false);
    expect(solo.includes("ys-deck-nav-btn")).toBe(false);
  });

  test("the navigation row follows the cards and disables only unavailable directions", () => {
    for (const selected of [0, 1, 2]) {
      const html = renderDeck(selected, 3, "portrait");
      const buttons = html.match(/<button [^>]*ys-deck-nav-btn[^>]*>/g) ?? [];
      expect(buttons.length).toBe(2);
      expect(html.lastIndexOf("data-deck-card") < html.indexOf("ys-deck-nav-btn")).toBe(true);
      expect(buttons[0]?.includes("disabled=")).toBe(selected === 0);
      expect(buttons[1]?.includes("disabled=")).toBe(selected === 2);
    }
  });

  test("there is a single readable face even at a half step and reduced motion snaps to it", () => {
    for (const position of [0, 0.25, 0.5, 1.49, 1.5, 1.51, 2.75, 3]) {
      const poses = [0, 1, 2, 3].map(i => deckCardPose(i, position, false));
      const visible = poses.filter(pose => !pose.hidden);
      expect(visible.filter(pose => !pose.peek).length).toBe(1);
      expect(visible.length <= 3).toBe(true);
      expect(poses[Math.round(position)]?.side).toBe("center");
      const center = Math.round(position);
      expect(deckCardPose(center, position, true)).toEqual(deckCardPose(center, center, false));
    }
  });
});
