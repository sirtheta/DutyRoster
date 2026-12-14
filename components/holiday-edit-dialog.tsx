"use client";

import { useActionState, useCallback, useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { updateHolidayRangeAction } from "@/app/(app)/holidays/actions";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { HolidayGroup } from "@/lib/holidays";

export function HolidayEditDialog({ group }: { group: Pick<HolidayGroup, "ids" | "from" | "to" | "name"> }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Feiertag bearbeiten">
          <Pencil className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Feiertag bearbeiten</DialogTitle>
          <DialogDescription>
            Tage im Zeitraum, die bereits ein anderer Feiertag sind, bleiben unverändert. Eine bereits erstellte
            Planung wird nicht neu berechnet.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a reopened dialog starts without the last error. */}
        {open && <HolidayEditForm group={group} onDone={close} />}
      </DialogContent>
    </Dialog>
  );
}

function HolidayEditForm({
  group,
  onDone,
}: {
  group: Pick<HolidayGroup, "ids" | "from" | "to" | "name">;
  onDone: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateHolidayRangeAction, undefined);

  useEffect(() => {
    if (state?.ok) {
      toast.success("Feiertag geändert");
      onDone();
    }
  }, [state, onDone]);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="ids" value={group.ids.join(",")} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="edit-from">Von</Label>
        <Input id="edit-from" name="from" type="date" defaultValue={group.from} required />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="edit-to">Bis</Label>
        <Input id="edit-to" name="to" type="date" defaultValue={group.to} required />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="edit-name">Name</Label>
        <Input id="edit-name" name="name" defaultValue={group.name} required />
      </div>
      {state?.error && <p className="text-sm text-destructive">{state.error}</p>}
      <DialogFooter>
        <Button type="submit" disabled={pending} size="sm">
          {pending ? "Speichern…" : "Speichern"}
        </Button>
      </DialogFooter>
    </form>
  );
}
