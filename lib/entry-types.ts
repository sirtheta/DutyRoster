import { EntryType } from "@prisma/client";

// `color`/`textColor` are plain hex: the Excel export parses them. UI code
// should use entryColor()/entryTextColor() instead, which allow a per-theme
// override (see `--entry-*` vars in app/globals.css).
export const TYPE_INFO: Record<EntryType, { label: string; color: string; textColor?: string }> = {
  S: { label: "Sanität (Dienst)", color: "#2563eb" }, // blau
  F: { label: "Ferien", color: "#eab308" }, // gelb
  G: { label: "Geschäftliche Absenz", color: "#16a34a" }, // grün
  C: { label: "Kompensieren", color: "#06b6d4" }, // cyan
  M: { label: "Militär", color: "#dc2626" }, // rot
  K: { label: "Kurzarbeit", color: "#a855f7" }, // lila
  TZ: { label: "Teilzeit", color: "#6b7280" }, // grau
  A: { label: "Ausbildung", color: "#4ade80" }, // hellgrün
  H: { label: "Homeoffice", color: "#111827", textColor: "#ffffff" }, // schwarz/weiss (dark mode: invertiert)
};

/** Theme-aware background/accent color of an entry type, for inline styles. */
export function entryColor(type: EntryType): string {
  return `var(--entry-${type.toLowerCase()}-bg, ${TYPE_INFO[type].color})`;
}

/** Theme-aware text color on top of entryColor(type). */
export function entryTextColor(type: EntryType): string {
  return `var(--entry-${type.toLowerCase()}-fg, ${TYPE_INFO[type].textColor ?? "#fff"})`;
}

// Types that the automation treats as "already occupied" and skips over.
export const AUTOMATION_BLOCKED: EntryType[] = ["F", "G", "M", "A", "K", "TZ", "H", "C"];

export const ENTRY_TYPES = Object.keys(TYPE_INFO) as EntryType[];
