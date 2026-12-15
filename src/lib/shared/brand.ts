export const productName = "Te lo dije";
export const monogram = productName
  .split(/\s+/)
  .map((word) => word[0])
  .join("")
  .slice(0, 3)
  .toUpperCase();
