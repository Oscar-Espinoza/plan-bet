import type { LayoutLoad } from "./$types";

// Register before hydration and on language changes. Cache the dictionary as
// a separate chunk instead of serializing it into every Spanish document.
export const load: LayoutLoad = async ({ data }) => {
  if (data.locale === "es") await import("#lib/shared/locale-es");
  return data;
};
