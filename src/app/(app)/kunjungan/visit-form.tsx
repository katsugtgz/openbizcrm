"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Compass, MapPin } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { logVisitAction } from "./actions";

export interface EmployeeOption {
  id: string;
  label: string;
}

export function VisitLogForm({
  employees,
  isAdmin,
}: {
  employees: EmployeeOption[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [gpsPending, setGpsPending] = useState(false);
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [gpsHint, setGpsHint] = useState<string | null>(null);

  function captureGps() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGpsHint(
        "Geolocation browser tidak tersedia — isi koordinat manual atau kosongkan.",
      );
      return;
    }
    setGpsPending(true);
    setGpsHint(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLon(pos.coords.longitude.toFixed(6));
        setGpsPending(false);
        toast.success("Koordinat GPS berhasil diambil.");
      },
      () => {
        setGpsPending(false);
        setGpsHint(
          "Gagal mengambil lokasi GPS (izin ditolak atau sinyal lemah). Gunakan input manual.",
        );
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await logVisitAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mencatat kunjungan.");
        return;
      }
      form.reset();
      setLat("");
      setLon("");
      setGpsHint(null);
      toast.success("Kunjungan lapangan berhasil dicatat.");
      router.refresh();
    });
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
      {isAdmin && employees.length > 0 && (
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="visit-employee">
            Karyawan (opsional — kosongkan untuk diri sendiri)
          </Label>
          <NativeSelect id="visit-employee" name="employeeId" defaultValue="">
            <option value="">Akun saya sendiri</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="visit-client">Nama Klien / Tujuan</Label>
        <Input
          id="visit-client"
          name="clientName"
          placeholder="cth. PT Sinar Abadi"
          maxLength={150}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="visit-location">Alamat / Label Lokasi</Label>
        <Input
          id="visit-location"
          name="locationLabel"
          placeholder="cth. Jl. Sudirman Kav. 52, Jakarta"
          maxLength={200}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="visit-lat">Latitude (opsional)</Label>
        <Input
          id="visit-lat"
          name="latitude"
          value={lat}
          onChange={(e) => setLat(e.target.value)}
          placeholder="-6.208763"
          className="font-mono text-xs"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="visit-lon">Longitude (opsional)</Label>
        <Input
          id="visit-lon"
          name="longitude"
          value={lon}
          onChange={(e) => setLon(e.target.value)}
          placeholder="106.845599"
          className="font-mono text-xs"
        />
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={captureGps}
          disabled={gpsPending}
        >
          <Compass className="size-4" aria-hidden="true" />
          {gpsPending ? "Mengambil GPS…" : "Ambil Koordinat GPS"}
        </Button>
        {gpsHint && <p className="text-xs text-muted-foreground">{gpsHint}</p>}
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="visit-notes">Catatan Kunjungan (opsional)</Label>
        <Textarea
          id="visit-notes"
          name="notes"
          rows={2}
          maxLength={1000}
          placeholder="cth. Presentasi penawaran paket tahunan"
        />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={pending}>
          <MapPin className="size-4" aria-hidden="true" />
          {pending ? "Menyimpan…" : "Catat Kunjungan"}
        </Button>
      </div>
    </form>
  );
}
