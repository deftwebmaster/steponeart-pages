export const checkoutSlug = (id: string) => id.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);

export function checkoutAmount(price: number | undefined) {
  if (price === undefined) return null;
  const value = price * 100;
  const cents = Math.round(value);
  return cents >= 50 && cents <= 99999999 && Math.abs(value - cents) < 0.000001 ? cents : null;
}
