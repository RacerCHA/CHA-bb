export function validate({outer, bore, length}) {
  if (![outer,bore,length].every(n => Number.isFinite(n) && n > 0) || bore >= outer) {
    throw new Error("Введите положительные размеры и внутренний диаметр меньше наружного.");
  }
}
export function makePart(cad, p) {
  validate(p);
  const outside = cad.makeCylinder(p.outer / 2, p.length);
  const inside = cad.makeCylinder(p.bore / 2, p.length);
  try { return outside.cut(inside); }
  finally { outside.delete(); inside.delete(); }
}
