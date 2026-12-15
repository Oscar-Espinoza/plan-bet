export const quickKinds = [
  "clown",
  "salt",
  "fire",
  "skull",
  "var",
  "laugh",
] as const;
export type QuickKind = (typeof quickKinds)[number];
export type ReactionKind = QuickKind | "shame" | "slander";
export const symbols: Record<ReactionKind, string> = {
  clown: "🤡",
  salt: "🧂",
  fire: "🔥",
  skull: "💀",
  var: "VAR",
  laugh: "😂",
  shame: "🫣",
  slander: "🤣",
};
// Persisted GIF IDs are the array indices. Append only.
export const stickers = [
  "TE LO DIJE",
  "¡GOOOL!",
  "A LLORAR",
  "PIDO VAR",
  "QUÉ BAILE",
  "YO SABÍA",
  "NOOO",
  "JA JA JA",
  "¡VAMOS!",
];
