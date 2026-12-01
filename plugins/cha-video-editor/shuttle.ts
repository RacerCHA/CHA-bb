export const shuttleSpeeds = [1, 2, 4, 8];
export function shuttleKey(current: number, code: string) {
  if (code === "KeyK") return 0;
  const direction = code === "KeyJ" ? -1 : code === "KeyL" ? 1 : 0;
  if (!direction) return current;
  if (Math.sign(current) !== direction) return direction;
  return direction * Math.min(8, Math.abs(current) * 2);
}
