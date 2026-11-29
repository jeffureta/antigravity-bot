import { describe, expect, it } from "vitest";
import { resolveMobileViewportState } from "../src/lib/grok-bot/mobileViewport";

describe("resolveMobileViewportState", () => {
  it("defaults to full-bleed (isKeyboardOpen=false) when visualViewport is null or undefined", () => {
    const state = resolveMobileViewportState({
      windowInnerHeight: 852,
      visualViewport: null,
    });
    expect(state).toEqual({
      isKeyboardOpen: false,
      viewportHeightPx: null,
      offsetTopPx: 0,
    });
  });

  it("treats minor height differences (<=120px) like browser chrome / standalone PWA bottom safe bar as normal screen (NOT keyboard)", () => {
    // On iOS standalone PWA (iPhone 15 Pro, innerHeight=852), visualViewport.height is often ~777px due to safe areas or home indicator, diff=75px <= 120px.
    const state = resolveMobileViewportState({
      windowInnerHeight: 852,
      visualViewport: {
        height: 777,
        offsetTop: 0,
      },
    });
    expect(state).toEqual({
      isKeyboardOpen: false,
      viewportHeightPx: null,
      offsetTopPx: 0,
    });
  });

  it("detects virtual keyboard open when height difference > 120px and tracks viewport height and offset", () => {
    // When software keyboard opens on iOS, visualViewport shrinks significantly, e.g. 516px (diff=336px > 120px).
    const state = resolveMobileViewportState({
      windowInnerHeight: 852,
      visualViewport: {
        height: 516,
        offsetTop: 0,
      },
    });
    expect(state).toEqual({
      isKeyboardOpen: true,
      viewportHeightPx: 516,
      offsetTopPx: 0,
    });
  });

  it("passes through offsetTop correctly when keyboard is open and viewport is panned", () => {
    const state = resolveMobileViewportState({
      windowInnerHeight: 852,
      visualViewport: {
        height: 480,
        offsetTop: 20,
      },
    });
    expect(state).toEqual({
      isKeyboardOpen: true,
      viewportHeightPx: 480,
      offsetTopPx: 20,
    });
  });
});
