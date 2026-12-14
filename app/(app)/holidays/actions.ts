"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import prisma from "@/lib/prisma";
import { requireAdmin } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { importHolidaysForYear } from "@/lib/holidays";
import { addDays } from "@/lib/date";
import logger from "@/lib/logger";

const log = logger.child({ module: "holidays" });

const holidaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1),
});

export async function createHolidayAction(
  _prevState: { error?: string } | undefined,
  formData: FormData
): Promise<{ error?: string }> {
  const session = await requireAdmin();
  const parsed = holidaySchema.safeParse({
    date: formData.get("date"),
    name: formData.get("name"),
  });
  if (!parsed.success) return { error: "Ungültige Eingabe." };

  // The (date, canton) unique index does not catch this: manual holidays have
  // canton NULL and SQLite treats NULLs as distinct.
  if (await prisma.holiday.findFirst({ where: { date: parsed.data.date }, select: { id: true } })) {
    return { error: "An diesem Datum ist bereits ein Feiertag erfasst." };
  }

  try {
    const holiday = await prisma.holiday.create({
      data: { ...parsed.data, year: parseInt(parsed.data.date.slice(0, 4), 10) },
    });
    await logAudit(session, "CREATE", "Holiday", holiday.id, parsed.data);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { error: "Dieser Feiertag existiert bereits." };
    }
    log.error({ err }, "Failed to create holiday");
    return { error: "Feiertag konnte nicht erstellt werden." };
  }

  revalidatePath("/holidays");
  return {};
}

/** Upper bound for one range, so a typo in the year can't create thousands of rows. */
const MAX_RANGE_DAYS = 366;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const holidayRangeSchema = z
  .object({ from: isoDate, to: isoDate, name: z.string().trim().min(1) })
  .refine((v) => v.from <= v.to, { message: "Von-Datum muss vor oder gleich Bis-Datum sein." })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 < MAX_RANGE_DAYS, {
    message: `Ein Zeitraum darf höchstens ${MAX_RANGE_DAYS} Tage umfassen.`,
  });

type HolidayDb = Pick<PrismaClient, "holiday">;

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/**
 * Days of `dates` that are not yet a holiday (of any canton). Checked in code
 * because the (date, canton) unique index lets manual holidays (canton NULL)
 * be duplicated in SQLite.
 */
async function freeDates(db: HolidayDb, dates: string[]): Promise<string[]> {
  const taken = await db.holiday.findMany({ where: { date: { in: dates } }, select: { date: true } });
  const takenSet = new Set(taken.map((h) => h.date));
  return dates.filter((d) => !takenSet.has(d));
}

async function createRangeDays(db: HolidayDb, dates: string[], name: string, rangeId: string): Promise<void> {
  await db.holiday.createMany({
    data: dates.map((date) => ({ date, name, rangeId, year: parseInt(date.slice(0, 4), 10) })),
  });
}

const ALL_DAYS_TAKEN = "Alle Tage im Zeitraum sind bereits Feiertage.";

export async function createHolidayRangeAction(
  _prevState: { error?: string } | undefined,
  formData: FormData
): Promise<{ error?: string }> {
  const session = await requireAdmin();
  const parsed = holidayRangeSchema.safeParse({
    from: formData.get("from"),
    to: formData.get("to"),
    name: formData.get("name") || "Betriebsferien",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };

  const { from, to, name } = parsed.data;
  // Days that already are a holiday (e.g. Christmas inside "Betriebsferien")
  // keep their own entry and are left out of the range.
  const dates = await freeDates(prisma, datesBetween(from, to));
  if (dates.length === 0) return { error: ALL_DAYS_TAKEN };

  try {
    await createRangeDays(prisma, dates, name, randomUUID());
  } catch (err) {
    log.error({ err, from, to }, "Failed to create holiday range");
    return { error: "Feiertage konnten nicht erstellt werden." };
  }

  await logAudit(session, "CREATE", "Holiday", undefined, { from, to, name, count: dates.length });
  revalidatePath("/holidays");
  return {};
}

/** Thrown inside the update transaction to roll back with a user-facing message. */
class HolidayUpdateError extends Error {}

const STALE = "Der Feiertag wurde inzwischen geändert. Bitte Seite neu laden.";

const holidayIdsSchema = z
  .string()
  .transform((s) => s.split(",").map(Number))
  .pipe(z.array(z.number().int().positive()).min(1).max(MAX_RANGE_DAYS));

/**
 * Replaces a manually entered holiday or range (the rows `ids`, as grouped in
 * the list view) with the range `from`–`to` named `name`. Days in the new
 * range that are already another holiday are left out, like on create.
 */
export async function updateHolidayRangeAction(
  _prevState: { error?: string; ok?: boolean } | undefined,
  formData: FormData
): Promise<{ error?: string; ok?: boolean }> {
  const session = await requireAdmin();
  const ids = holidayIdsSchema.safeParse(formData.get("ids") ?? "");
  const parsed = holidayRangeSchema.safeParse({
    from: formData.get("from"),
    to: formData.get("to"),
    name: formData.get("name"),
  });
  if (!ids.success) return { error: "Ungültige Eingabe." };
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };

  const { from, to, name } = parsed.data;
  let before: { from: string; to: string; name: string };
  let count: number;
  try {
    ({ before, count } = await prisma.$transaction(async (tx) => {
      const rows = await tx.holiday.findMany({ where: { id: { in: ids.data } }, orderBy: { date: "asc" } });
      if (rows.length !== ids.data.length) throw new HolidayUpdateError(STALE);
      if (rows.some((r) => r.canton !== null)) {
        throw new HolidayUpdateError("Importierte Feiertage können nicht bearbeitet werden.");
      }
      const rangeIds = new Set(rows.map((r) => r.rangeId));
      const rangeId = rows[0].rangeId;
      // Every day of the range must be part of the edit, or the rest would be orphaned.
      if (rangeIds.size > 1 || (rangeId && (await tx.holiday.count({ where: { rangeId } })) !== rows.length)) {
        throw new HolidayUpdateError(STALE);
      }

      await tx.holiday.deleteMany({ where: { id: { in: ids.data } } });
      const dates = await freeDates(tx, datesBetween(from, to));
      if (dates.length === 0) throw new HolidayUpdateError(ALL_DAYS_TAKEN);
      await createRangeDays(tx, dates, name, rangeId ?? randomUUID());

      return {
        before: { from: rows[0].date, to: rows[rows.length - 1].date, name: rows[0].name },
        count: dates.length,
      };
    }));
  } catch (err) {
    if (err instanceof HolidayUpdateError) return { error: err.message };
    log.error({ err, ids: ids.data }, "Failed to update holiday range");
    return { error: "Feiertag konnte nicht geändert werden." };
  }

  await logAudit(session, "UPDATE", "Holiday", undefined, { before, after: { from, to, name, count } });
  revalidatePath("/holidays");
  return { ok: true };
}

export async function deleteHolidayAction(id: number): Promise<void> {
  const session = await requireAdmin();
  await prisma.holiday.delete({ where: { id } });
  await logAudit(session, "DELETE", "Holiday", id);
  revalidatePath("/holidays");
}

export async function deleteHolidaysAction(ids: number[]): Promise<void> {
  const session = await requireAdmin();
  await prisma.holiday.deleteMany({ where: { id: { in: ids } } });
  for (const id of ids) {
    await logAudit(session, "DELETE", "Holiday", id);
  }
  revalidatePath("/holidays");
}

export async function importHolidaysAction(rawYear: number, rawCanton: string): Promise<{ count: number }> {
  const session = await requireAdmin();
  const year = z.number().int().min(2000).max(2100).parse(rawYear);
  const canton = z.string().regex(/^[A-Z]{2}$/, "Ungültiger Kanton.").parse(rawCanton);
  const count = await importHolidaysForYear(year, canton);
  await logAudit(session, "CREATE", "Holiday", undefined, { year, canton, count });
  revalidatePath("/holidays");
  return { count };
}
