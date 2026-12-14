export function clampMenuPosition(
  anchorX: number,
  anchorY: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
) {
  return {
    x: Math.max(margin, Math.min(anchorX, viewportWidth - menuWidth - margin)),
    y: Math.max(margin, Math.min(anchorY, viewportHeight - menuHeight - margin)),
  };
}
