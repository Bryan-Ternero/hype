import type { DubLanguage } from "../db/schema.js";

export type { DubLanguage };
export const DUB_LANGUAGES = ["es", "en"] as const;
export const LANGUAGE_NAME: Record<DubLanguage, string> = { en: "English", es: "Spanish" };

/** Maps a Whisper language name ("English") or code ("en", "es-MX") to a supported language, else null. */
export function normalizeLanguage(value: string | null | undefined): DubLanguage | null {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "english" || v === "en" || v.startsWith("en-") || v.startsWith("en_")) return "en";
  if (v === "spanish" || v === "español" || v === "espanol" || v === "castilian" || v === "es" || v.startsWith("es-") || v.startsWith("es_")) return "es";
  return null;
}

export const otherLanguage = (lang: DubLanguage): DubLanguage => (lang === "en" ? "es" : "en");
