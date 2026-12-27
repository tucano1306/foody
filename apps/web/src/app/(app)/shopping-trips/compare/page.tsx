import Icono from '@/components/ui/Icono';
import Link from 'next/link';
import { api } from '@/lib/api';
import ModernTitle from '@/components/layout/ModernTitle';

function formatMoney(value: number): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

interface PriceEntry {
  productId: string;
  productName: string;
  storeName: string;
  /** Qué marca era. null = compras anteriores a anotar la marca. */
  brand: string | null;
  minPrice: number;
  maxPrice: number;
  avgPrice: number;
  purchaseCount: number;
  lastSeenAt: string;
}

interface ProductGroup {
  productId: string;
  productName: string;
  entries: PriceEntry[];
  cheapest: PriceEntry;
  priceDiff: number;
}

function getStoreEmoji(isCheapest: boolean, isMostExpensive: boolean): string {
  if (isCheapest) return '✅';
  if (isMostExpensive) return '📈';
  return '🏪';
}

function getPriceColor(isCheapest: boolean, isMostExpensive: boolean): string {
  if (isCheapest) return 'text-sky-700';
  if (isMostExpensive) return 'text-blue-600';
  return 'text-slate-700';
}

function groupByProduct(rows: PriceEntry[]): ProductGroup[] {
  const map = new Map<string, PriceEntry[]>();
  for (const row of rows) {
    const list = map.get(row.productId) ?? [];
    list.push(row);
    map.set(row.productId, list);
  }

  const groups: ProductGroup[] = [];
  for (const [productId, entries] of map) {
    const sorted = [...entries].sort((a, b) => a.minPrice - b.minPrice);
    const cheapest = sorted[0];
    const mostExpensive = sorted.at(-1)!;
    const priceDiff = mostExpensive.minPrice - cheapest.minPrice;
    groups.push({ productId, productName: entries[0].productName, entries: sorted, cheapest, priceDiff });
  }

  return groups.sort((a, b) => b.priceDiff - a.priceDiff);
}

export default async function PriceComparisonPage() {
  let rows: PriceEntry[] = [];
  try {
    rows = await api.shoppingTrips.priceComparison();
  } catch {
    rows = [];
  }

  const groups = groupByProduct(rows);

  return (
    <div className="space-y-4">
      <ModernTitle
        title="Comparar precios"
        subtitle="Dónde sale más barato"
        action={
          <Link href="/shopping-trips" className="text-sm text-slate-500 hover:text-slate-700 font-medium">
            ← Mis compras
          </Link>
        }
      />

      {groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center">
          <p className="text-5xl mb-3"><Icono e="📊" className="h-10 w-10" /></p>
          <p className="text-slate-700 font-semibold">Sin datos de comparación aún</p>
          <p className="text-sm text-slate-500 mt-1">
            Completa algunas compras en distintos supermercados y Foody comparará precios automáticamente.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => (
            <div key={group.productId} className="rounded-2xl bg-white border border-slate-100 shadow-sm overflow-hidden">
              {/* Product header */}
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
                <p className="font-bold text-slate-800">{group.productName}</p>
                {group.entries.length > 1 && (
                  <span className="text-xs font-semibold px-2 py-1 rounded-full bg-sky-50 text-sky-700">
                    Ahorras {formatMoney(group.priceDiff)} comprando en {group.cheapest.storeName}
                  </span>
                )}
              </div>

              {/* Store rows */}
              <ul>
                {group.entries.map((entry, idx) => {
                  const isCheapest = idx === 0 && group.entries.length > 1;
                  const isMostExpensive = idx === group.entries.length - 1 && group.entries.length > 1;
                  return (
                    <li
                      key={`${entry.productId}-${entry.storeName}-${entry.brand ?? ''}`}
                      className={`flex items-center gap-3 px-4 py-3 border-b border-slate-50 last:border-0 ${isCheapest ? 'bg-sky-50/60' : ''}`}
                    >
                      <span className="text-lg w-6 shrink-0">
                        <Icono e={getStoreEmoji(isCheapest, isMostExpensive)} />
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-800 truncate">
                          {entry.storeName}
                          {/* La marca, cuando se anotó: es la mitad de la
                              respuesta a «¿cuál me conviene?». */}
                          {entry.brand && (
                            <span className="ml-1.5 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-700 align-middle">
                              {entry.brand}
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {entry.purchaseCount} {entry.purchaseCount === 1 ? 'compra' : 'compras'} · último {formatDate(entry.lastSeenAt)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className={`font-bold text-lg ${getPriceColor(isCheapest, isMostExpensive)}`}>
                          {formatMoney(entry.minPrice)}
                        </p>
                        {entry.minPrice !== entry.maxPrice && (
                          <p className="text-[11px] text-slate-400">
                            hasta {formatMoney(entry.maxPrice)}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
