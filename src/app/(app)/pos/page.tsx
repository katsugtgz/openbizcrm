import { Suspense } from "react";
import { redirect } from "next/navigation";
import { ShoppingBag } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listProducts, recentSales } from "@/lib/pos/service";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { formatIDR } from "@/lib/money";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ProductGrid } from "./product-grid";
import { AddProductDialog } from "./add-product-dialog";
import { RestockButton } from "./restock-button";

export const metadata = { title: "POS" };

async function PosData({ orgId, userId }: { orgId: string; userId: string }) {
  await requireOrgRole(userId, orgId, "member");
  const [products, sales] = await Promise.all([
    listProducts(orgId),
    recentSales(orgId, 10),
  ]);

  const recentSalesCard =
    products.length > 0 || sales.length > 0 ? (
      <Card>
        <CardHeader>
          <CardTitle>Penjualan Terakhir</CardTitle>
          <CardDescription>
            {sales.length === 0
              ? "Riwayat transaksi kasir akan tampil di sini."
              : `Menampilkan ${sales.length} transaksi terbaru.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sales.length === 0 ? (
            <EmptyState
              icon={ShoppingBag}
              title="Belum ada penjualan"
              description="Pilih produk dari katalog lalu lakukan checkout untuk mencatat transaksi."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Struk</TableHead>
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sales.map(({ sale, items }) => (
                  <TableRow key={sale.id}>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <span className="font-mono text-xs font-medium">
                          {sale.saleNumber}
                        </span>
                        <Badge variant="neutral" className="w-fit uppercase">
                          {sale.paymentMethod}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs whitespace-normal text-muted-foreground">
                      {items
                        .map((i) => `${i.productName} ×${i.qty}`)
                        .join(", ")}
                    </TableCell>
                    <TableCell className="text-right text-[13px] font-medium tabular-nums">
                      {formatIDR(sale.total)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    ) : null;

  const restockCard =
    products.length > 0 ? (
      <Card>
        <CardHeader>
          <CardTitle>Restock Cepat</CardTitle>
          <CardDescription>Tambah stok produk tersedia.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {products.map((p) => (
            <RestockButton
              key={p.id}
              productId={p.id}
              productName={p.name}
            />
          ))}
        </CardContent>
      </Card>
    ) : null;

  // Tanggal default transaksi dihitung server lalu dikirim sebagai string —
  // klien tidak memanggil new Date() saat render (hindari hydration mismatch).
  const today = jakartaDateISO(new Date());

  return (
    <ProductGrid
      today={today}
      products={products.map((p) => ({
        id: p.id,
        name: p.name,
        sku: p.sku,
        price: p.price,
        stockQty: p.stockQty,
      }))}
      emptyCatalogAction={
        <AddProductDialog label="Tambah Produk Pertama" variant="outline" />
      }
      recentSalesSlot={recentSalesCard}
      restockSlot={restockCard}
    />
  );
}

function PosSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
      <div className="space-y-6">
        <Skeleton className="h-64 w-full rounded-2xl" />
        <Skeleton className="h-56 w-full rounded-2xl" />
      </div>
      <Skeleton className="h-80 w-full rounded-2xl" />
    </div>
  );
}

export const instant = false;

export default async function PosPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Operasi & Penjualan"
        title="POS"
        description="Kasir cepat: pilih produk, checkout, pemotongan stok dan jurnal otomatis."
        actions={<AddProductDialog />}
      />
      <Suspense fallback={<PosSkeleton />}>
        <PosData orgId={orgId} userId={userId} />
      </Suspense>
    </div>
  );
}
