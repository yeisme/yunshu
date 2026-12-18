import { describe, expect, test } from "bun:test";
import { createElement, type PointerEvent as ReactPointerEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createScrubChannel,
  shouldCancelOnLostPointerCapture,
  useScrubGesture,
  type ScrubChannel,
} from "./scrub-channel";

interface MockDeckElement {
  dataset: Record<string, string | undefined>;
  capturedIds: Set<number>;
  setPointerCapture: (id: number) => void;
  releasePointerCapture: (id: number) => void;
  hasPointerCapture: (id: number) => boolean;
}

function makeMockDeckElement(onCapture?: (id: number) => void): MockDeckElement {
  const capturedIds = new Set<number>();
  return {
    dataset: {},
    capturedIds,
    setPointerCapture(id: number) {
      capturedIds.add(id);
      onCapture?.(id);
    },
    releasePointerCapture(id: number) {
      capturedIds.delete(id);
    },
    hasPointerCapture(id: number) {
      return capturedIds.has(id);
    },
  };
}

function makePointerEvent(
  overrides: Partial<{
    pointerId: number;
    button: number;
    isPrimary: boolean;
    clientX: number;
    clientY: number;
    timeStamp: number;
    target: unknown;
    currentTarget: unknown;
  }>,
): ReactPointerEvent<HTMLElement> {
  return {
    pointerId: 1,
    button: 0,
    isPrimary: true,
    clientX: 200,
    clientY: 120,
    timeStamp: 100,
    target: overrides.currentTarget,
    currentTarget: overrides.currentTarget,
    ...overrides,
  } as unknown as ReactPointerEvent<HTMLElement>;
}

function mountGesture(
  channel: ScrubChannel,
  selected: number,
  onCommit: (index: number) => void,
) {
  let captured: ReturnType<typeof useScrubGesture> | null = null;
  function Probe() {
    captured = useScrubGesture(channel, "index", selected, onCommit, () => 120);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!captured) throw new Error("useScrubGesture did not initialize");
  return captured as ReturnType<typeof useScrubGesture>;
}

describe("scrub-channel lostpointercapture bubbling regression", () => {
  test("shouldCancelOnLostPointerCapture ignores bubbling child events and accepts self events", () => {
    const deck = {} as HTMLElement;
    const childCard = {} as HTMLElement;

    expect(
      shouldCancelOnLostPointerCapture({ target: childCard, currentTarget: deck }),
    ).toBe(false);
    expect(
      shouldCancelOnLostPointerCapture({ target: deck, currentTarget: deck }),
    ).toBe(true);
  });

  test("bubbling lostpointercapture from child during touch swipe does NOT cancel ObjectDeck drag", () => {
    const channel = createScrubChannel([0, 1, 2]);
    const commits: number[] = [];
    const gesture = mountGesture(channel, 0, (idx) => commits.push(idx));

    const childCard = { tagName: "BUTTON" };
    let deck!: MockDeckElement;
    deck = makeMockDeckElement((pointerId) => {
      // Simulate browser behavior on touch swipe: transferring pointer capture from
      // the implicitly-captured child button to the parent `.ys-deck` dispatches a
      // bubbling `lostpointercapture` whose `target` is the child, not `currentTarget`.
      gesture.events.onLostPointerCapture(
        makePointerEvent({
          pointerId,
          target: childCard,
          currentTarget: deck,
        }),
      );
    });

    // Touch down on child card inside `.ys-deck`
    gesture.events.onPointerDown(
      makePointerEvent({
        pointerId: 7,
        clientX: 280,
        clientY: 200,
        timeStamp: 1000,
        target: childCard,
        currentTarget: deck,
      }),
    );

    // First horizontal move crosses 6px threshold -> `.ys-deck` calls setPointerCapture ->
    // child fires bubbling lostpointercapture; drag MUST stay alive and advance index!
    gesture.events.onPointerMove(
      makePointerEvent({
        pointerId: 7,
        clientX: 250,
        clientY: 202,
        timeStamp: 1016,
        target: childCard,
        currentTarget: deck,
      }),
    );
    expect(deck.dataset.dragging).toBe("true");
    expect(deck.hasPointerCapture(7)).toBe(true);
    expect(channel.get().index > 0).toBe(true);

    // Continue swiping left gently (~70px over 160ms) and release -> commits card index 1
    gesture.events.onPointerMove(
      makePointerEvent({
        pointerId: 7,
        clientX: 210,
        clientY: 204,
        timeStamp: 1120,
        target: deck,
        currentTarget: deck,
      }),
    );
    gesture.events.onPointerUp(
      makePointerEvent({
        pointerId: 7,
        clientX: 210,
        clientY: 204,
        timeStamp: 1180,
        target: deck,
        currentTarget: deck,
      }),
    );

    expect(commits).toEqual([1]);
    expect(channel.get().index).toBe(1);
    expect(channel.get().settled).toBe(true);
  });

  test("direct lostpointercapture on the deck itself (target === currentTarget) cancels drag cleanly", () => {
    const channel = createScrubChannel([0, 1, 2]);
    const commits: number[] = [];
    const gesture = mountGesture(channel, 0, (idx) => commits.push(idx));

    const deck = makeMockDeckElement();

    gesture.events.onPointerDown(
      makePointerEvent({
        pointerId: 9,
        clientX: 280,
        clientY: 200,
        timeStamp: 2000,
        target: deck,
        currentTarget: deck,
      }),
    );
    gesture.events.onPointerMove(
      makePointerEvent({
        pointerId: 9,
        clientX: 220,
        clientY: 200,
        timeStamp: 2020,
        target: deck,
        currentTarget: deck,
      }),
    );
    expect(deck.dataset.dragging).toBe("true");
    expect(channel.get().index > 0).toBe(true);

    // Direct lostpointercapture on `.ys-deck` itself MUST cancel drag and reset to selected (0)
    gesture.events.onLostPointerCapture(
      makePointerEvent({
        pointerId: 9,
        target: deck,
        currentTarget: deck,
      }),
    );

    expect(deck.dataset.dragging).toBe(undefined);
    expect(deck.hasPointerCapture(9)).toBe(false);
    expect(channel.get().index).toBe(0);
    expect(channel.get().settled).toBe(true);
    expect(commits).toEqual([]);
  });
});
