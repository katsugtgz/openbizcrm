import { TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * Baris header tabel berakhiran kolom aksi: satu `<th>` per label, lalu
 * kolom "Aksi" rata kanan di posisi terakhir.
 */
export function TableHeaderRow({ labels }: { labels: string[] }) {
  return (
    <TableHeader>
      <TableRow>
        {labels.map((label) => (
          <TableHead key={label}>{label}</TableHead>
        ))}
        <TableHead className="text-right">Aksi</TableHead>
      </TableRow>
    </TableHeader>
  );
}
