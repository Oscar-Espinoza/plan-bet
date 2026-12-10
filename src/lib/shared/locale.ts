import type spanishMessages from "./messages.es.json";
export type Locale = "en" | "es";
export type Message = keyof typeof spanishMessages;
export type TranslationValues = Record<string, string | number | undefined>;

/**
 * The reader's saved choice (the `locale` cookie) wins; without one, the
 * first of English or Spanish in the browser's Accept-Language, by weight.
 */
export function requestLocale(
  cookie: string | undefined,
  acceptLanguage: string | null | undefined,
): Locale {
  if (cookie === "es" || cookie === "en") return cookie;
  const preferred = (acceptLanguage ?? "")
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().toLowerCase().split(";");
      const q = params.find((param) => param.trim().startsWith("q="));
      return {
        language: tag.split("-")[0],
        weight: q ? Number(q.trim().slice(2)) || 0 : 1,
        index,
      };
    })
    .filter(({ language }) => language === "es" || language === "en")
    .sort((a, b) => b.weight - a.weight || a.index - b.index)[0];
  return preferred?.language === "es" ? "es" : "en";
}
export function intlLocale(locale: Locale) {
  return locale === "es" ? "es-AR" : "en-US";
}

type Template = { pattern: RegExp; names: string[]; translated: string };

// The Spanish dictionary is not imported here: this module is in every
// page's client bundle, and English readers should not download 40 KB of
// Spanish. `locale-es.ts` registers it — the server imports that eagerly, the
// browser only once the reader has picked Spanish (see LanguageProvider).
// Until it is registered, Spanish falls back to the English source string.
let spanish: Record<string, string> | undefined;
let templates: Template[] | undefined;
export function registerSpanish(messages: Record<string, string>) {
  spanish = messages;
  templates = undefined;
}

// Some existing API responses and stored wager labels contain interpolated
// English. Match only complete known messages, never words in user content.
// Built on the first miss rather than at import, so English readers never
// compile them.
function spanishTemplates(): Template[] {
  templates ??= Object.entries(spanish ?? {})
    .filter(([key]) => key.includes("{p"))
    // Specific wager labels must win over broad templates such as "{p0} goals".
    .sort(
      ([a], [b]) =>
        b.replace(/\{p\d+\}/g, "").length - a.replace(/\{p\d+\}/g, "").length,
    )
    .map(([key, translated]) => {
      const names = [...key.matchAll(/\{(p\d+)\}/g)].map((match) => match[1]!);
      const escaped = key
        .split(/\{p\d+\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      return {
        pattern: new RegExp("^" + escaped.join("(.+?)") + "$"),
        names,
        translated,
      };
    });
  return templates;
}
export function translate(
  locale: Locale,
  message: string | null | undefined,
  values: TranslationValues = {},
): string {
  if (!message) return "";
  let translated =
    locale === "es" ? (spanish?.[message.trim()] ?? message) : message;
  if (
    locale === "es" &&
    translated === message &&
    Object.keys(values).length === 0
  ) {
    for (const template of spanishTemplates()) {
      const match = template.pattern.exec(message);
      if (!match) continue;
      translated = template.translated;
      values = Object.fromEntries(
        template.names.map((key, index) => [key, match[index + 1]]),
      );
      break;
    }
  }
  return translated.replace(/\{(\w+)\}/g, (match, key: string) =>
    values[key] === undefined ? match : String(values[key]),
  );
}
const numberFormatters = new Map<string, Intl.NumberFormat>();

function getNumberFormatter(locale: Locale, decimals?: number) {
  const key = `${locale}:${decimals ?? ""}`;
  let fmt = numberFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(intlLocale(locale), {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numberFormatters.set(key, fmt);
  }
  return fmt;
}

export function translator(locale: Locale) {
  return {
    locale,
    formatNumber: (value: number, decimals?: number) =>
      getNumberFormatter(locale, decimals).format(value),
    t: (message: string | null | undefined, values?: TranslationValues) =>
      translate(locale, message, values),
  };
}
