import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Session } from "next-auth";
import { createTestDatabase, createTestUser } from "../test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = createTestDatabase();
vi.mock("@/lib/prisma", () => ({ get default() { return db.prisma; } }));

let currentSession: Session;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => currentSession) }));

const mockRedirect = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});
vi.mock("next/navigation", () => ({ redirect: mockRedirect }));

function sessionFor(userId: number, role: "Admin" | "Editor" | "Viewer"): Session {
  return { user: { id: String(userId), name: "Test", email: "test@example.com", role }, expires: "2099-01-01" } as Session;
}

function formData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("holidays actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects a non-admin from creating a holiday", async () => {
    const editor = await db.prisma.user.create({ data: createTestUser({ role: "Editor" }) });
    currentSession = sessionFor(editor.id, "Editor");

    const { createHolidayAction } = await import("@/app/(app)/holidays/actions");
    await expect(
      createHolidayAction(undefined, formData({ date: "2026-08-01", name: "Test" }))
    ).rejects.toThrow("REDIRECT:/calendar");
  });

  it("creates a single holiday and logs an audit entry", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayAction(undefined, formData({ date: "2026-08-01", name: "Test-Feiertag" }));

    expect(res.error).toBeUndefined();
    const holiday = await db.prisma.holiday.findFirstOrThrow({ where: { date: "2026-08-01" } });
    expect(holiday.name).toBe("Test-Feiertag");
    expect(holiday.year).toBe(2026);
    const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { entityType: "Holiday" } });
    expect(audit.action).toBe("CREATE");
  });

  it("rejects invalid input for a single holiday", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayAction(undefined, formData({ date: "not-a-date", name: "Test" }));

    expect(res.error).toBe("Ungültige Eingabe.");
  });

  it("creates every day of a holiday range", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayRangeAction(
      undefined,
      formData({ from: "2026-07-01", to: "2026-07-03", name: "Betriebsferien" })
    );

    expect(res.error).toBeUndefined();
    const created = await db.prisma.holiday.findMany({ where: { name: "Betriebsferien" } });
    expect(created).toHaveLength(3);
    const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { entityType: "Holiday" } });
    expect(JSON.parse(audit.details!)).toMatchObject({ count: 3 });
  });

  it("gives all days of a range one shared rangeId", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    await createHolidayRangeAction(undefined, formData({ from: "2026-07-20", to: "2026-07-22", name: "Range" }));

    const created = await db.prisma.holiday.findMany({ where: { name: "Range" } });
    expect(new Set(created.map((h) => h.rangeId)).size).toBe(1);
    expect(created[0].rangeId).toBeTruthy();
  });

  it("leaves days that already are a holiday out of a new range", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");
    await db.prisma.holiday.create({ data: { date: "2027-12-25", name: "Weihnachten", canton: "BE", year: 2027 } });
    await db.prisma.holiday.create({ data: { date: "2027-12-27", name: "Manuell", year: 2027 } });

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayRangeAction(
      undefined,
      formData({ from: "2027-12-24", to: "2027-12-28", name: "Betriebsferien" })
    );

    expect(res.error).toBeUndefined();
    const range = await db.prisma.holiday.findMany({ where: { name: "Betriebsferien", year: 2027 } });
    expect(range.map((h) => h.date).sort()).toEqual(["2027-12-24", "2027-12-26", "2027-12-28"]);
    expect(await db.prisma.holiday.count({ where: { date: "2027-12-27" } })).toBe(1);
  });

  it("does not create a range twice over the same days", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    const input = { from: "2028-07-01", to: "2028-07-03", name: "Doppelt" };
    await createHolidayRangeAction(undefined, formData(input));
    const res = await createHolidayRangeAction(undefined, formData(input));

    expect(res.error).toMatch(/bereits Feiertage/);
    expect(await db.prisma.holiday.count({ where: { name: "Doppelt" } })).toBe(3);
  });

  it("rejects a range longer than a year", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayRangeAction(
      undefined,
      formData({ from: "2030-01-01", to: "2031-01-02", name: "Zu lang" })
    );

    expect(res.error).toMatch(/höchstens 366 Tage/);
    expect(await db.prisma.holiday.count({ where: { name: "Zu lang" } })).toBe(0);
  });

  it("rejects a second manual holiday on the same date", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayAction } = await import("@/app/(app)/holidays/actions");
    await createHolidayAction(undefined, formData({ date: "2029-08-01", name: "Eins" }));
    const res = await createHolidayAction(undefined, formData({ date: "2029-08-01", name: "Zwei" }));

    expect(res.error).toMatch(/bereits ein Feiertag/);
    expect(await db.prisma.holiday.count({ where: { date: "2029-08-01" } })).toBe(1);
  });

  it("rejects a holiday range where 'from' is after 'to'", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
    const res = await createHolidayRangeAction(
      undefined,
      formData({ from: "2026-07-10", to: "2026-07-01", name: "Betriebsferien" })
    );

    expect(res.error).toMatch(/Von-Datum/);
  });

  describe("updateHolidayRangeAction", () => {
    async function range(from: string, to: string, name: string) {
      const { createHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      await createHolidayRangeAction(undefined, formData({ from, to, name }));
      return db.prisma.holiday.findMany({ where: { name, date: { gte: from, lte: to } }, orderBy: { date: "asc" } });
    }

    async function asAdmin() {
      const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
      currentSession = sessionFor(admin.id, "Admin");
    }

    it("moves, resizes and renames a range, keeping its rangeId", async () => {
      await asAdmin();
      const rows = await range("2035-07-01", "2035-07-05", "BF35");

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: rows.map((r) => r.id).join(","), from: "2035-07-03", to: "2035-07-09", name: "BF35 neu" })
      );

      expect(res).toEqual({ ok: true });
      expect(await db.prisma.holiday.count({ where: { name: "BF35" } })).toBe(0);
      const after = await db.prisma.holiday.findMany({ where: { name: "BF35 neu" }, orderBy: { date: "asc" } });
      expect(after.map((h) => h.date)).toEqual([
        "2035-07-03", "2035-07-04", "2035-07-05", "2035-07-06", "2035-07-07", "2035-07-08", "2035-07-09",
      ]);
      expect(new Set(after.map((h) => h.rangeId))).toEqual(new Set([rows[0].rangeId]));
      const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { entityType: "Holiday", action: "UPDATE" } });
      expect(JSON.parse(audit.details!)).toEqual({
        before: { from: "2035-07-01", to: "2035-07-05", name: "BF35" },
        after: { from: "2035-07-03", to: "2035-07-09", name: "BF35 neu", count: 7 },
      });
    });

    it("turns a legacy range without rangeId into one", async () => {
      await asAdmin();
      const legacy = await Promise.all(
        ["2036-07-01", "2036-07-02"].map((date) =>
          db.prisma.holiday.create({ data: { date, name: "Alt", year: 2036 } })
        )
      );

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: legacy.map((h) => h.id).join(","), from: "2036-07-01", to: "2036-07-03", name: "Alt" })
      );

      expect(res.ok).toBe(true);
      const after = await db.prisma.holiday.findMany({ where: { name: "Alt", year: 2036 } });
      expect(after).toHaveLength(3);
      expect(after[0].rangeId).toBeTruthy();
      expect(new Set(after.map((h) => h.rangeId)).size).toBe(1);
    });

    it("skips days that are another holiday", async () => {
      await asAdmin();
      const rows = await range("2037-12-20", "2037-12-22", "BF37");
      await db.prisma.holiday.create({ data: { date: "2037-12-25", name: "Weihnachten", canton: "BE", year: 2037 } });

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      await updateHolidayRangeAction(
        undefined,
        formData({ ids: rows.map((r) => r.id).join(","), from: "2037-12-24", to: "2037-12-26", name: "BF37" })
      );

      const after = await db.prisma.holiday.findMany({ where: { name: "BF37" }, orderBy: { date: "asc" } });
      expect(after.map((h) => h.date)).toEqual(["2037-12-24", "2037-12-26"]);
    });

    it("rolls back when every new day is already a holiday", async () => {
      await asAdmin();
      const rows = await range("2038-07-01", "2038-07-02", "BF38");
      await db.prisma.holiday.create({ data: { date: "2038-08-01", name: "Bundesfeier", canton: "BE", year: 2038 } });

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: rows.map((r) => r.id).join(","), from: "2038-08-01", to: "2038-08-01", name: "BF38" })
      );

      expect(res.error).toMatch(/bereits Feiertage/);
      expect(await db.prisma.holiday.count({ where: { name: "BF38" } })).toBe(2);
    });

    it("refuses to edit imported holidays", async () => {
      await asAdmin();
      const imported = await db.prisma.holiday.create({
        data: { date: "2039-08-01", name: "Bundesfeier", canton: "BE", year: 2039 },
      });

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: String(imported.id), from: "2039-08-02", to: "2039-08-02", name: "X" })
      );

      expect(res.error).toMatch(/Importierte/);
      expect(await db.prisma.holiday.findUnique({ where: { id: imported.id } })).not.toBeNull();
    });

    it("refuses an edit that covers only part of a range", async () => {
      await asAdmin();
      const rows = await range("2040-07-01", "2040-07-03", "BF40");

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: String(rows[0].id), from: "2040-07-01", to: "2040-07-01", name: "BF40" })
      );

      expect(res.error).toMatch(/inzwischen geändert/);
      expect(await db.prisma.holiday.count({ where: { name: "BF40" } })).toBe(3);
    });

    it("refuses when a holiday was deleted meanwhile", async () => {
      await asAdmin();

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      const res = await updateHolidayRangeAction(
        undefined,
        formData({ ids: "999999", from: "2041-07-01", to: "2041-07-01", name: "Weg" })
      );

      expect(res.error).toMatch(/inzwischen geändert/);
    });

    it("rejects a non-admin", async () => {
      const editor = await db.prisma.user.create({ data: createTestUser({ role: "Editor" }) });
      currentSession = sessionFor(editor.id, "Editor");

      const { updateHolidayRangeAction } = await import("@/app/(app)/holidays/actions");
      await expect(
        updateHolidayRangeAction(undefined, formData({ ids: "1", from: "2042-07-01", to: "2042-07-01", name: "X" }))
      ).rejects.toThrow("REDIRECT:/calendar");
    });
  });

  it("deletes a single holiday", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");
    const holiday = await db.prisma.holiday.create({ data: { date: "2026-08-01", name: "Test", year: 2026 } });

    const { deleteHolidayAction } = await import("@/app/(app)/holidays/actions");
    await deleteHolidayAction(holiday.id);

    expect(await db.prisma.holiday.findUnique({ where: { id: holiday.id } })).toBeNull();
    const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { action: "DELETE" } });
    expect(audit.entityId).toBe(holiday.id);
  });

  it("deletes multiple holidays and logs one audit entry per deletion", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");
    const h1 = await db.prisma.holiday.create({ data: { date: "2026-08-01", name: "A", year: 2026 } });
    const h2 = await db.prisma.holiday.create({ data: { date: "2026-08-02", name: "B", year: 2026 } });

    const { deleteHolidaysAction } = await import("@/app/(app)/holidays/actions");
    await deleteHolidaysAction([h1.id, h2.id]);

    expect(await db.prisma.holiday.findMany()).toHaveLength(0);
    expect(await db.prisma.auditLog.count({ where: { action: "DELETE" } })).toBe(2);
  });

  it("imports holidays for a canton/year and logs the result", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { importHolidaysAction } = await import("@/app/(app)/holidays/actions");
    const { count } = await importHolidaysAction(2026, "BE");

    expect(count).toBeGreaterThan(0);
    const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { entityType: "Holiday", action: "CREATE" } });
    expect(JSON.parse(audit.details!)).toMatchObject({ year: 2026, canton: "BE", count });
  });

  it("rejects an invalid canton code for import", async () => {
    const admin = await db.prisma.user.create({ data: createTestUser({ role: "Admin" }) });
    currentSession = sessionFor(admin.id, "Admin");

    const { importHolidaysAction } = await import("@/app/(app)/holidays/actions");
    await expect(importHolidaysAction(2026, "invalid")).rejects.toThrow();
  });
});
