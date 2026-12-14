import { describe, expect, it } from "vitest";
import { clampMenuPosition } from "./menuPosition";

describe("clampMenuPosition", () => {
  it("keeps a menu inside the viewport when opened near its lower-right corner", () => {
    expect(clampMenuPosition(980, 740, 240, 300, 1000, 800)).toEqual({ x: 752, y: 492 });
  });

  it("uses the margin when the viewport is smaller than the menu", () => {
    expect(clampMenuPosition(80, 60, 300, 200, 200, 120)).toEqual({ x: 8, y: 8 });
  });
});
