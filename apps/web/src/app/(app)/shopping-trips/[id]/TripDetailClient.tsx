'use client';

import Icono from '@/components/ui/Icono';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { Product, ShoppingTripDetail, UpdateShoppingTripDto } from '@foody/types';
import { haptic } from '@/lib/haptic';
import { useToast } from '@/components/ui/Toast';
import ConTarjetaToggle from '@/components/ui/ConTarjetaToggle';
import KindPicker from '@/components/ui/KindPicker';
import { expenseKindMeta, type ExpenseKind } from '@/lib/expense-kind';
import TripSplitsEditor from '@/components/shopping/TripSplitsEditor';
import { normalizeSplits, tripKindAmounts, validateSplits, type TripSplitInput } from '@/lib/trip-splits';
import ModalLayer from '@/components/ui/ModalLayer';
import { aCampoDeFecha, formatFecha } from '@/lib/app-time';
import { precioSeConserva } from '@/lib/precios-compra';

interface Props {
  readonly trip: ShoppingTripDetail;
  readonly products: Product[];
}

interface EditItem {
  key: string;
  productId: string;
  name: string;
  quantity: string;
  price: string; // '' = sin precio manual (Foody lo estima del total)
}

function formatCurrency(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

function formatDate(iso: string): string {
  try {
    // El día que era en Miami. Un ticket del calendario (medianoche UTC) sigue
    // en su día; una compra cerrada en Súper por la noche ya no sale con el
    // día siguiente. Ver app-time.ts.
    return formatFecha(iso, { dateStyle: 'long' });
  } catch {
    return iso;
  }
}

/**
 * Una línea del ticket, que lleva a su producto en la despensa.
 *
 * Es un enlace cuando hay producto al que ir y un simple recuadro cuando no
 * —una línea de un ticket cuyo producto se borró después no debe convertirse en
 * un enlace roto—. Mismo aspecto en los dos casos: lo único que cambia es que
 * uno responde al toque.
 */
function ItemRow({
  productId,
  children,
}: {
  readonly productId: string | null;
  readonly children: React.ReactNode;
}) {
  const shell = 'flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2';
  if (!productId) return <div className={shell}>{children}</div>;
  return (
    <Link
      href={`/products/${productId}`}
      className={`${shell} transition hover:border-sky-200 hover:bg-sky-50/60 active:scale-[0.99]`}
    >
      {children}
      <span className="sr-only">Ver este producto en tu despensa</span>
    </Link>
  );
}

function itemsFromTrip(trip: ShoppingTripDetail): EditItem[] {
  return trip.items.map((pp) => ({
    key: pp.id,
    productId: pp.productId,
    name: pp.productName ?? 'Producto',
    quantity: String(pp.quantity),
    // Se conserva todo precio que no sea un reparto del total: el tecleado en
    // el súper, el de la última compra, el puesto a mano aquí. Antes solo se
    // conservaba `manual`, y los del súper —guardados con otro origen— se
    // vaciaban: guardar el ticket repartía el total entre las unidades y un
    // Walmart de $111.69 acabó con veinte productos a $2.25.
    price: precioSeConserva(pp.priceSource) && pp.unitPrice != null ? pp.unitPrice.toFixed(2) : '',
  }));
}

/** Lo que importa de la lista de productos para saber si se tocó. */
function firmaDeProductos(items: readonly EditItem[]): string {
  return JSON.stringify(items.map((it) => [it.productId, it.quantity.trim(), it.price.trim()]));
}

export default function TripDetailClient({ trip, products }: Readonly<Props>) {
  const router = useRouter();
  const toast = useToast();

  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * «💳 Con tarjeta» se cambia con un toque, sin entrar a editar. Lo de aquí
   * es solo lo tocado mientras el servidor contesta: en cuanto la foto nueva
   * trae el mismo valor (o uno distinto, cambiado en otro sitio), manda ella.
   */
  const [tarjetaTocada, setTarjetaTocada] = useState<boolean | null>(null);
  const [guardandoTarjeta, setGuardandoTarjeta] = useState(false);
  useEffect(() => {
    setTarjetaTocada(null);
  }, [trip.paidWithCredit]);
  const conTarjeta = tarjetaTocada ?? trip.paidWithCredit;

  async function cambiarTarjeta(nuevo: boolean) {
    setTarjetaTocada(nuevo);
    setGuardandoTarjeta(true);
    try {
      const res = await fetch(`/api/proxy/shopping-trips/${trip.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ paidWithCredit: nuevo }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast.show(nuevo ? 'Guardado: con tarjeta' : 'Guardado: de la cuenta', 'success');
      router.refresh();
    } catch {
      setTarjetaTocada(null);
      toast.show('No se pudo guardar. Prueba otra vez', 'error');
    } finally {
      setGuardandoTarjeta(false);
    }
  }

  // ── Campos de edición ────────────────────────────────────────────────────
  const [store, setStore] = useState(trip.storeName ?? '');
  const [date, setDate] = useState(aCampoDeFecha(trip.purchasedAt));
  const [total, setTotal] = useState(trip.totalAmount > 0 ? trip.totalAmount.toFixed(2) : '');
  const [notes, setNotes] = useState(trip.notes ?? '');
  /** Reclasificar: un restaurante que entró como super tiene que poder mudarse. */
  const [kind, setKind] = useState<ExpenseKind>(trip.kind);
  /** Cómo está repartido hoy este ticket; se puede rehacer al editar. */
  const [splits, setSplits] = useState<TripSplitInput[]>(
    (trip.splits ?? []).map((s) => ({ kind: s.kind, amount: s.amount, note: s.note })),
  );
  const [items, setItems] = useState<EditItem[]>(() => itemsFromTrip(trip));
  const [search, setSearch] = useState('');

  const addedIds = useMemo(() => new Set(items.map((it) => it.productId)), [items]);
  const searchQ = search.trim().toLowerCase();
  const candidates = useMemo(
    () =>
      searchQ.length === 0
        ? []
        : products
            .filter((p) => !addedIds.has(p.id))
            .filter((p) => p.name.toLowerCase().includes(searchQ))
            .slice(0, 6),
    [products, searchQ, addedIds],
  );

  const parsedTotal = Number.parseFloat(total);
  const totalValid = Number.isFinite(parsedTotal) && parsedTotal > 0;
  const storeValid = store.trim().length > 0;
  // Repartir más de lo que costó el ticket lo dejaría descuadrado: se corta
  // aquí, con el motivo a la vista.
  const splitError = validateSplits(totalValid ? parsedTotal : 0, splits);
  /** Cuánto de este ticket cuenta en cada sitio, con el MISMO cálculo que el plan. */
  const desglose = tripKindAmounts(trip.kind, trip.totalAmount, trip.splits ?? []);
  const canSave = storeValid && totalValid && splitError === null && !saving;

  function startEdit() {
    setStore(trip.storeName ?? '');
    setDate(aCampoDeFecha(trip.purchasedAt));
    setTotal(trip.totalAmount > 0 ? trip.totalAmount.toFixed(2) : '');
    setNotes(trip.notes ?? '');
    setKind(trip.kind);
    setSplits((trip.splits ?? []).map((s) => ({ kind: s.kind, amount: s.amount, note: s.note })));
    setItems(itemsFromTrip(trip));
    setSearch('');
    setError(null);
    setEditing(true);
  }

  function cancelEdit() {
    setEditing(false);
    setError(null);
  }

  function addProduct(p: Product) {
    setItems((prev) => [
      ...prev,
      {
        key: crypto.randomUUID(),
        productId: p.id,
        name: p.name,
        quantity: '1',
        price: p.lastPurchasePrice == null ? '' : p.lastPurchasePrice.toFixed(2),
      },
    ]);
    setSearch('');
    haptic(10);
  }

  function updateItem(key: string, patch: Partial<EditItem>) {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }

  function removeItem(key: string) {
    setItems((prev) => prev.filter((it) => it.key !== key));
  }

  async function handleSave() {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const movedOut = trip.kind === 'grocery' && kind !== 'grocery';
      // Los productos solo se mandan si cambiaron ellos o el total. Mandarlos
      // siempre hacía que cambiar la fecha o la tienda reescribiera todas las
      // compras del ticket y repartiera de nuevo lo que no tenía precio.
      const productosCambiaron =
        firmaDeProductos(items) !== firmaDeProductos(itemsFromTrip(trip)) ||
        Math.abs(parsedTotal - trip.totalAmount) >= 0.005;
      const dto: UpdateShoppingTripDto = {
        storeName: store.trim(),
        purchasedAt: new Date(date).toISOString(),
        totalAmount: parsedTotal,
        splits: normalizeSplits(splits),
        notes,
        kind,
        ...(productosCambiaron
          ? {
              items: items.map((it) => {
                const qty = Number.parseFloat(it.quantity);
                const price = Number.parseFloat(it.price);
                const hasPrice = Number.isFinite(price) && price >= 0 && it.price.trim() !== '';
                return {
                  productId: it.productId,
                  quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
                  ...(hasPrice ? { unitPrice: price } : {}),
                };
              }),
            }
          : {}),
      };
      const res = await fetch(`/api/proxy/shopping-trips/${trip.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(dto),
      });
      if (!res.ok) {
        let msg = `No se pudo guardar (error ${res.status})`;
        try {
          const data = (await res.json()) as { message?: string };
          if (data.message) msg = data.message;
        } catch { /* cuerpo no-JSON */ }
        throw new Error(msg);
      }
      haptic([15, 40, 20]);
      setEditing(false);
      if (movedOut) {
        // Sacarlo de Compras sin decirlo dejaría al usuario buscando un ticket
        // que ya no está en esta lista.
        toast.show('Movido a tu Plan financiero', 'success');
        router.push('/plan');
      } else {
        toast.show('Ticket actualizado', 'success');
      }
      router.refresh();
    } catch (e) {
      const msg = e instanceof TypeError
        ? 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.'
        : e instanceof Error ? e.message : 'Error al guardar';
      setError(msg);
      toast.show('No se pudo guardar', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      const res = await fetch(`/api/proxy/shopping-trips/${trip.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok && res.status !== 204) throw new Error(`Error ${res.status}`);
      haptic([15, 40, 20]);
      toast.show('Ticket eliminado', 'success');
      router.push('/shopping-trips');
      router.refresh();
    } catch {
      toast.show('No se pudo eliminar el ticket', 'error');
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className={`space-y-4 ${editing ? 'pb-28' : ''}`}>
      {/* Volver a donde el ticket vive de verdad: si no es de super, Compras no
          lo lista y el enlace llevaría a una pantalla sin él. */}
      {trip.kind === 'grocery' ? (
        <Link href="/shopping-trips" className="text-sm text-slate-500 hover:text-slate-700">
          ← Volver a compras
        </Link>
      ) : (
        <Link href="/plan" className="text-sm text-slate-500 hover:text-slate-700">
          ← Volver al plan financiero
        </Link>
      )}

      {/* ── Encabezado del ticket ─────────────────────────────────────────── */}
      <header className="rounded-2xl bg-white p-5 shadow-sm border border-slate-100">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-brand-600 font-semibold">Ticket</p>
          {!editing && (
            <div className="flex items-center gap-1.5">
              {/* Qué clase de gasto es, a la vista: es la diferencia entre
                  aparecer en Compras o en el plan, y hasta ahora era invisible. */}
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 font-bold">
                {expenseKindMeta(trip.kind).emoji} {expenseKindMeta(trip.kind).label}
              </span>
              {/* Que este ticket está repartido, dicho como tal.
                  Aquí había un chip con la estrategia de reparto de PRECIOS
                  («Mixto» = manual_partial), un detalle interno que, junto al
                  chip «Súper», se leía como «este ticket es súper y mixto» —
                  justo la frase que ahora significa otra cosa. */}
              {desglose.length > 1 && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">
                  ✂️ Repartido
                </span>
              )}
            </div>
          )}
        </div>

        {editing ? (
          <div className="mt-3 space-y-3">
            {/* Reclasificar es la primera opción del editor a propósito: cambia
                dónde vive el ticket, y todo lo demás depende de eso. */}
            <KindPicker value={kind} onChange={setKind} />

            {/* Volver a repartir un ticket ya guardado: el reparto se decide
                mirando el recibo, y eso pasa a menudo DESPUÉS de guardarlo. */}
            {totalValid && (
              <TripSplitsEditor
                total={parsedTotal}
                mainKind={kind}
                splits={splits}
                onChange={setSplits}
              />
            )}
            <label className="block">
              <span className="block text-xs font-semibold text-slate-500 mb-1">
                Tienda <span className="text-blue-500">*</span>
              </span>
              <input
                type="text"
                value={store}
                onChange={(e) => setStore(e.target.value)}
                placeholder="Ej. Walmart, Publix, Soriana…"
                className={`w-full rounded-xl border px-3 py-2.5 text-sm text-slate-800 focus:outline-none focus:border-brand-500 ${
                  storeValid ? 'border-slate-200 bg-white' : 'border-blue-300 bg-blue-50'
                }`}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="block text-xs font-semibold text-slate-500 mb-1">Fecha</span>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 focus:border-brand-500 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-semibold text-slate-500 mb-1">
                  Total pagado <span className="text-blue-500">*</span>
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={total}
                  onChange={(e) => setTotal(e.target.value)}
                  placeholder="0.00"
                  className={`w-full rounded-xl border px-3 py-2.5 text-sm font-semibold text-slate-800 focus:outline-none focus:border-brand-500 ${
                    totalValid ? 'border-slate-200 bg-white' : 'border-blue-300 bg-blue-50'
                  }`}
                />
              </label>
            </div>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-bold text-slate-800 mt-1">
              {trip.storeName ?? 'Sin tienda'}
            </h1>
            <p className="text-sm text-slate-500 mt-1">{formatDate(trip.purchasedAt)}</p>
            <div className="mt-3 flex items-center justify-between">
              <p className="text-sm text-slate-500">
                {trip.items.length} producto{trip.items.length === 1 ? '' : 's'}
              </p>
              <p className="text-2xl font-bold text-brand-700">
                {formatCurrency(trip.totalAmount, trip.currency)}
              </p>
            </div>

            {/* A dónde fue cada parte de este ticket.
                Sin esto, un ticket repartido se veía EXACTAMENTE igual que uno
                que no lo estaba: el titular decía «$35.71» y «2 productos», y
                los $21.94 que el usuario mandó a farmacia no aparecían por
                ninguna parte. Hizo el reparto y la app se lo escondió, así que
                lo lógico era pensar que se habían perdido. */}
            {desglose.length > 1 && (
              <div className="mt-3 divide-y divide-slate-100 rounded-xl bg-slate-50 px-3.5 ring-1 ring-slate-100">
                {desglose.map((parte) => (
                  <div key={parte.kind} className="flex items-center justify-between gap-3 py-2">
                    <span className="text-xs font-semibold text-slate-600">
                      <span aria-hidden="true">{expenseKindMeta(parte.kind).emoji}</span>{' '}
                      {expenseKindMeta(parte.kind).groupLabel}
                      {parte.kind !== trip.kind && (
                        <span className="ml-1 text-slate-400">· fuera del súper</span>
                      )}
                    </span>
                    <span className="text-sm font-bold tabular-nums text-slate-900">
                      {formatCurrency(parte.amount, trip.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-3">
              <ConTarjetaToggle value={conTarjeta} onChange={(v) => void cambiarTarjeta(v)} disabled={guardandoTarjeta} />
            </div>
          </>
        )}
      </header>

      {/* ── Acciones (modo vista) ─────────────────────────────────────────── */}
      {!editing && (
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={startEdit}
            className="flex items-center justify-center gap-2 rounded-xl bg-brand-600 text-white px-4 py-3 text-sm font-semibold shadow hover:bg-brand-700 active:scale-[0.98] transition"
          >
            Editar ticket
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="flex items-center justify-center gap-2 rounded-xl border border-blue-200 text-blue-600 px-4 py-3 text-sm font-semibold hover:bg-blue-50 active:scale-[0.98] transition"
          >
            Eliminar
          </button>
        </div>
      )}

      {/* ── Productos ─────────────────────────────────────────────────────────
          Solo tiene sentido en el super. En una cena o un tanque de gasolina no
          hay nada que vincular, y el bloque solo invitaría a llenar el catálogo
          de cosas que nadie va a reponer. Si un ticket reclasificado conserva
          productos de antes, se siguen mostrando para poder quitarlos. */}
      {(kind === 'grocery' || items.length > 0 || trip.items.length > 0) && (
      <section className="rounded-2xl bg-white p-4 shadow-sm border border-slate-100">
        <h2 className="font-semibold text-slate-800 mb-3">
          Productos ({editing ? items.length : trip.items.length})
        </h2>

        {editing ? (
          <div className="space-y-2">
            {items.length === 0 && (
              <p className="rounded-xl bg-slate-50 text-slate-400 text-sm px-3 py-4 text-center">
                Sin productos — se guardará solo el total.
              </p>
            )}
            {items.map((it) => (
              <div key={it.key} className="rounded-xl border border-slate-100 bg-slate-50/50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-slate-800 truncate">{it.name}</p>
                  <button
                    type="button"
                    onClick={() => removeItem(it.key)}
                    className="text-xs text-blue-500 hover:text-blue-700 shrink-0"
                  >
                    Quitar
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <label className="block">
                    <span className="block text-[11px] text-slate-400 mb-0.5">
                      Cantidad
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      value={it.quantity}
                      onChange={(e) => updateItem(it.key, { quantity: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[11px] text-slate-400 mb-0.5">
                      Precio unitario (opcional)
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      placeholder="Foody lo estima"
                      value={it.price}
                      onChange={(e) => updateItem(it.key, { price: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                    />
                  </label>
                </div>
              </div>
            ))}

            {/* Agregar producto */}
            <div className="relative pt-1">
              <input
                type="text"
                placeholder="＋ Buscar producto para agregar…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-dashed border-brand-300 bg-brand-50/40 px-3 py-2.5 text-sm text-slate-800 placeholder-brand-400 focus:border-brand-500 focus:outline-none"
              />
              {candidates.length > 0 && (
                <div className="absolute z-10 left-0 right-0 mt-1 rounded-xl border border-slate-200 bg-white shadow-md max-h-44 overflow-auto">
                  {candidates.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProduct(p)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-brand-50 flex items-center justify-between"
                    >
                      <span className="font-medium text-slate-700 truncate">{p.name}</span>
                      <span className="text-xs text-slate-400 ml-2 shrink-0">{p.unit}</span>
                    </button>
                  ))}
                </div>
              )}
              {searchQ.length > 0 && candidates.length === 0 && (
                <p className="mt-1 px-1 text-xs text-slate-400">Sin coincidencias en tu catálogo.</p>
              )}
            </div>
          </div>
        ) : (
          <ul className="space-y-2">
            {trip.items.length === 0 && (
              <li className="rounded-xl bg-slate-50 text-slate-400 text-sm px-3 py-4 text-center">
                Este ticket solo registra el total — edítalo para agregar productos.
              </li>
            )}
            {/* Cada línea LLEVA a su producto en la despensa.
                Antes era texto muerto: se veía «3 × Harina pan» en el ticket y
                para saber cuánto queda en casa, a qué precio se compró antes o
                cuántas veces se ha comprado, había que salir a Productos y
                buscarlo a mano. Son la misma cosa contada desde dos lados —lo
                que compraste y lo que tienes—, así que ahora se toca y se
                llega. */}
            {trip.items.map((item) => (
              <li key={item.id}>
              <ItemRow productId={item.productId}>
                <div className="min-w-0">
                  <p className="font-medium text-slate-800 truncate">
                    {item.quantity} × {item.productName ?? 'Producto'}
                  </p>
                  <p className="text-xs text-slate-500 flex items-center gap-1">
                    {item.unitPrice != null && (
                      <>
                        {formatCurrency(item.unitPrice, item.currency)} c/u
                        {item.priceSource === 'allocated' && (
                          <span className="text-[11px] px-1.5 py-0.5 bg-sky-100 text-sky-700 rounded">
                            est.
                          </span>
                        )}
                      </>
                    )}
                    {item.unitPrice == null && <span className="text-slate-400">Sin precio</span>}
                  </p>
                </div>
                <p className="font-semibold text-slate-700">
                  {item.totalPrice == null ? '—' : formatCurrency(item.totalPrice, item.currency)}
                </p>
              </ItemRow>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      {/* ── Notas ─────────────────────────────────────────────────────────── */}
      {editing ? (
        <section className="rounded-2xl bg-white p-4 shadow-sm border border-slate-100">
          <h2 className="font-semibold text-slate-800 mb-2">Notas</h2>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notas opcionales…"
            className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-800 placeholder-slate-300 focus:border-brand-500 focus:outline-none resize-none"
          />
        </section>
      ) : (
        trip.notes && (
          <section className="rounded-2xl bg-white p-4 shadow-sm border border-slate-100">
            <h2 className="font-semibold text-slate-800 mb-2">Notas</h2>
            <p className="text-sm text-slate-600 whitespace-pre-wrap">{trip.notes}</p>
          </section>
        )
      )}

      {error && (
        <p className="rounded-xl bg-blue-50 text-blue-700 text-sm px-3 py-2">{error}</p>
      )}

      {/* ── Barra fija de guardado (modo edición) ─────────────────────────── */}
      {editing && (
        // Encima de la barra de pestañas, igual que en el alta: en `bottom-0`
        // la navegacion --que va en z-40-- tapaba «Guardar cambios».
        <div className="fixed inset-x-0 bottom-[var(--tabbar-h)] md:bottom-0 z-30 border-t border-slate-100 bg-white/95 backdrop-blur px-4 py-3">
          <div className="container mx-auto max-w-5xl flex items-center justify-between gap-3">
            <div>
              <p className="text-xs text-slate-500">Total</p>
              <p className="text-lg font-bold text-slate-800">
                {totalValid ? formatCurrency(parsedTotal, trip.currency) : '—'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={cancelEdit}
                disabled={saving}
                className="rounded-xl border border-slate-200 text-slate-600 px-4 py-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={!canSave}
                className="rounded-xl bg-brand-600 text-white px-6 py-3 text-sm font-semibold shadow hover:bg-brand-700 disabled:bg-slate-300 disabled:cursor-not-allowed transition"
              >
                {saving ? 'Guardando…' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de confirmación de borrado ──────────────────────────────── */}
      {confirmingDelete && (
        <ModalLayer>
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <button
            type="button"
            aria-label="Cerrar"
            onClick={() => !deleting && setConfirmingDelete(false)}
            className="absolute inset-0 bg-black/50 backdrop-blur-sm cursor-default"
          />
          <div className="relative w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl animate-fade-up">
            <div className="text-center">
              <span className="text-4xl"><Icono e="🗑️" className="h-9 w-9" /></span>
              <h3 className="text-lg font-bold text-slate-800 mt-2">¿Eliminar este ticket?</h3>
              <p className="text-sm text-slate-500 mt-1">
                Se borrará el ticket de {trip.storeName ?? 'esta compra'} y sus{' '}
                {trip.items.length} producto{trip.items.length === 1 ? '' : 's'} del historial.
                Esta acción no se puede deshacer.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 mt-5">
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleting}
                className="rounded-xl border border-slate-200 text-slate-600 px-4 py-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-xl bg-blue-600 text-white px-4 py-3 text-sm font-semibold shadow hover:bg-blue-700 disabled:opacity-60 transition"
              >
                {deleting ? 'Eliminando…' : 'Sí, eliminar'}
              </button>
            </div>
          </div>
        </div>
        </ModalLayer>
      )}
    </div>
  );
}
