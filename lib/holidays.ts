import Holidays from "date-holidays";
import type { Holiday, PrismaClient } from "@prisma/client";
import defaultPrisma from "@/lib/prisma";
import { addDays, toDateString } from "@/lib/date";

/**
 * Imports the statutory holidays of a canton for a year from `date-holidays`
 * into the DB. Holidays already present (same date + canton) are skipped so
 * manual adjustments are preserved.
 */
export async function importHolidaysForYear(
  year: number,
  canton: string,
  prisma: PrismaClient = defaultPrisma
): Promise<number> {
  const hd = new Holidays("CH", canton);
  const holidays = hd.getHolidays(year).filter((h) => h.type === "public");

  let imported = 0;
  for (const h of holidays) {
    const date = toDateString(new Date(h.date));
    try {
      await prisma.holiday.create({
        data: { date, name: h.name, canton, year },
      });
      imported++;
    } catch {
      // unique constraint (date, canton) — already imported, skip
    }
  }
  return imported;
}

/** All holidays of a year as a Set of YYYY-MM-DD strings (across cantons). */
export async function holidaySetForYear(
  year: number,
  prisma: PrismaClient = defaultPrisma
): Promise<Set<string>> {
  const rows = await prisma.holiday.findMany({ where: { year }, select: { date: true } });
  return new Set(rows.map((r) => r.date));
}

export type HolidayGroup = {
  ids: number[];
  from: string;
  to: string;
  name: string;
  canton: string | null;
  rangeId: string | null;
};

/**
 * Groups holidays for the list view so a multi-day range shows as one row.
 * Days sharing a `rangeId` form one group even when other holidays lie in
 * between (e.g. "Betriebsferien" spanning Christmas). Days without one fall
 * back to merging consecutive days with the same name/canton (ranges entered
 * before `rangeId` existed, blocks of imported holidays).
 * Assumes `holidays` is sorted by date ascending.
 */
export function groupConsecutiveHolidays(holidays: Holiday[]): HolidayGroup[] {
  const groups: HolidayGroup[] = [];
  const byRange = new Map<string, HolidayGroup>();
  let lastPlain: HolidayGroup | undefined;
  for (const h of holidays) {
    if (h.rangeId) {
      const group = byRange.get(h.rangeId);
      if (group) {
        group.to = h.date;
        group.ids.push(h.id);
      } else {
        const created = { ids: [h.id], from: h.date, to: h.date, name: h.name, canton: h.canton, rangeId: h.rangeId };
        byRange.set(h.rangeId, created);
        groups.push(created);
      }
      continue;
    }
    if (
      lastPlain &&
      groups[groups.length - 1] === lastPlain &&
      lastPlain.name === h.name &&
      lastPlain.canton === h.canton &&
      addDays(lastPlain.to, 1) === h.date
    ) {
      lastPlain.to = h.date;
      lastPlain.ids.push(h.id);
    } else {
      lastPlain = { ids: [h.id], from: h.date, to: h.date, name: h.name, canton: h.canton, rangeId: null };
      groups.push(lastPlain);
    }
  }
  return groups;
}
