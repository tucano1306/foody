import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import { getRouteUser, unauthorized, notFound } from '@/lib/route-helpers';
import { nombreDeTiendaCanonico } from '@/lib/stores-data';
import { allocate, resolveItems, round2 } from '@/lib/trip-allocation';
import type { ShoppingTripItemDto, TripSplitDto } from '@foody/types';
import { normalizeShare } from '@/lib/expense-scope';
import { normalizeExpenseKind, type ExpenseKind } from '@/lib/expense-kind';
import { ensureExpenseKindSchema, ensureExpenseScopeSchema, ensureTripCreditSchema, ensureTripSplitsSchema } from '@/lib/ensure-schema';
import { normalizeSplits, validateSplits } from '@/lib/trip-splits';
import { revalidateAfterPurchase } from '@/lib/revalidate-purchases';
import { refreshLastPurchase } from '@/lib/last-purchase';
import { programarSyncComputo } from '@/lib/computo/programar';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  await ensureExpenseKindSchema();
  const { id } = await params;
  const rows = await sql`SELECT * FROM shopping_trips WHERE id = ${id} AND user_id = ${user.userId} LIMIT 1`;
  if (!rows.length) return notFound();
  return NextResponse.json(rows[0]);
}

interface UpdateTripBody {
  storeName?: string;
  purchasedAt?: string;
  totalAmount?: number;
  notes?: string;
  /** 0-100: qué parte de la compra es del negocio. */
  businessShare?: number;
  /** Reclasificar el ticket: super, comida fuera, farmacia… */
  kind?: ExpenseKind;
  /** Corregir con qué se pagó: tarjeta de crédito o de la cuenta. */
  paidWithCredit?: boolean;
  splits?: TripSplitDto[];
  items?: ShoppingTripItemDto[];
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  // Lleva el cambio a Computo después de responder (solo el dueño; ver lib/computo).
  programarSyncComputo(user.userId);
  const { id } = await params;
  const body = await request.json() as UpdateTripBody;
  await ensureExpenseScopeSchema();
  await ensureExpenseKindSchema();
  await ensureTripSplitsSchema();
  await ensureTripCreditSchema();

  // Per-user isolation: fetch the current row first (also validates ownership).
  const existing = await sql`SELECT * FROM shopping_trips WHERE id = ${id} AND user_id = ${user.userId} LIMIT 1`;
  if (!existing.length) return notFound();
  const current = existing[0] as { date: string; total_spent: number | string | null; store_name: string | null; currency: string | null; kind?: string | null };

  // Reclasificar es opcional: sin `kind` en el cuerpo el ticket se queda donde
  // estaba. Solo se toca cuando el usuario lo pide explícitamente.
  const kind = body.kind === undefined ? null : normalizeExpenseKind(body.kind);
  const effectiveKind = kind ?? normalizeExpenseKind(current.kind);

  // Escrito como ya existe («publix» → «Publix»); vacío = no cambia.
  const storeName = await nombreDeTiendaCanonico(user.userId, body.storeName);
  const purchasedAt = typeof body.purchasedAt === 'string' ? body.purchasedAt : null;
  const totalAmount = typeof body.totalAmount === 'number' && Number.isFinite(body.totalAmount)
    ? round2(body.totalAmount)
    : null;
  const items = Array.isArray(body.items) ? body.items : null;

  const effectiveTotal = totalAmount ?? round2(Number(current.total_spent ?? 0));
  if (items !== null && items.length === 0 && effectiveTotal <= 0) {
    return NextResponse.json(
      { message: 'Agrega al menos un producto o un total mayor a 0' },
      { status: 400 },
    );
  }

  // El reparto se valida contra el total que va a QUEDAR, no contra el que
  // había: bajar el total de un ticket ya repartido lo dejaría descuadrado.
  const splits = body.splits === undefined ? null : normalizeSplits(body.splits);
  if (splits !== null) {
    const splitError = validateSplits(effectiveTotal, splits);
    if (splitError) return NextResponse.json({ message: splitError }, { status: 400 });
  }

  const rows = await sql`
    UPDATE shopping_trips SET
      store_name = COALESCE(${storeName}, store_name),
      date = COALESCE(${purchasedAt}, date),
      total_spent = COALESCE(${totalAmount}, total_spent),
      notes = COALESCE(${typeof body.notes === 'string' ? body.notes : null}, notes),
      -- Poder RE-clasificar una compra ya guardada, no solo las nuevas: si no,
      -- todo lo comprado antes de existir el ámbito quedaría personal para
      -- siempre y no habría forma de corregirlo.
      business_share = COALESCE(${body.businessShare === undefined ? null : normalizeShare(body.businessShare)}, business_share),
      -- Mismo criterio con el tipo de gasto: un restaurante que entró como
      -- super tiene que poder mudarse al plan sin borrar y volver a crear.
      kind = COALESCE(${kind}, kind),
      -- Ausente = como estaba: un ticket editado por otra cosa no pierde la
      -- marca de tarjeta que se le puso desde el ahorro.
      paid_with_credit = COALESCE(${typeof body.paidWithCredit === 'boolean' ? body.paidWithCredit : null}, paid_with_credit),
      updated_at = NOW()
    WHERE id = ${id} AND user_id = ${user.userId} RETURNING *
  `;
  const trip = rows[0] as Record<string, unknown>;
  const effectiveStore = (trip.store_name as string | null) ?? null;
  // El driver devuelve `date` como objeto Date; String(Date) produce
  // "GMT-0400 (…)" que Postgres no puede parsear — normaliza a ISO.
  const effectiveDate = new Date(trip.date as string).toISOString();
  const currency = (trip.currency as string | null) ?? 'USD';
  const now = new Date().toISOString();

  // `splits` ausente deja el reparto como estaba; `[]` lo borra. Se reescribe
  // entero en vez de casar fila por fila: son pocas y sin identidad propia
  // —nadie referencia «el split 3»—, así que emparejarlas solo añadiría formas
  // de que el total deje de cuadrar.
  if (splits !== null) {
    await sql`DELETE FROM shopping_trip_splits WHERE trip_id = ${id} AND user_id = ${user.userId}`;
    for (const part of splits) {
      await sql`
        INSERT INTO shopping_trip_splits (id, trip_id, user_id, kind, amount, note, created_at)
        VALUES (${randomUUID()}, ${id}, ${user.userId}, ${part.kind}, ${part.amount}, ${part.note}, ${now})
      `;
    }
  }

  if (items === null) {
    // Metadata-only edit: keep the trip's purchases consistent with the new
    // store/date so stats and price history don't drift apart.
    if (storeName !== null || purchasedAt !== null) {
      await sql`
        UPDATE product_purchases
        SET store_name = ${effectiveStore}, purchased_at = ${effectiveDate}
        WHERE trip_id = ${id} AND user_id = ${user.userId}
      `;
    }
    return NextResponse.json({ trip, items: [] });
  }

  // Items edit: rewrite this trip's purchases with a fresh allocation, the
  // same way POST creates them.
  const resolved = resolveItems(items);
  const allocations = allocate(resolved, effectiveTotal, 'manual_partial');

  // Los productos que tenía el ticket antes de editarlo: si alguno sale, su
  // precio tiene que volver a la compra anterior.
  const antes = await sql`
    DELETE FROM product_purchases WHERE trip_id = ${id} AND user_id = ${user.userId}
    RETURNING product_id
  `;
  const productosAntes = (antes as Array<{ product_id: string }>).map((r) => String(r.product_id));

  const productIds: string[] = [];
  for (let i = 0; i < resolved.length; i += 1) {
    const item = resolved[i];
    const alloc = allocations[i];
    productIds.push(item.productId);
    await sql`
      INSERT INTO product_purchases
        (product_id, trip_id, quantity, unit_price, total_price, price_source, currency, purchased_at, store_name, user_id, created_at)
      VALUES
        (${item.productId}, ${id}, ${item.quantity}, ${alloc.unitPrice}, ${alloc.totalPrice}, ${alloc.priceSource}, ${currency}, ${effectiveDate}, ${effectiveStore}, ${user.userId}, ${now})
    `;
  }

  // Lo de antes y lo de ahora: un producto que sale del ticket vuelve a su
  // compra anterior, y si no le queda ninguna, pierde el precio.
  await refreshLastPurchase(user.userId, [...productosAntes, ...productIds], { quitarSiNoQueda: true });

  if (effectiveKind === 'grocery' && productIds.length > 0) {
    await sql`
      UPDATE products
      SET stock_level = 'full', stock_updated_at = NOW(), is_running_low = false, needs_shopping = false, updated_at = NOW()
      WHERE id = ANY(${productIds}::uuid[])
        AND user_id = ${user.userId}
    `;
    // Restocked products must also leave the shopping list.
    await sql`
      DELETE FROM shopping_list_items
      WHERE product_id = ANY(${productIds}::uuid[])
        AND user_id = ${user.userId}
    `;
  }

  revalidateAfterPurchase();
  return NextResponse.json({ trip, items: allocations });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  // Lleva el cambio a Computo después de responder (solo el dueño; ver lib/computo).
  programarSyncComputo(user.userId);
  const { id } = await params;

  // Per-user isolation. Remove the trip's purchases first so stats and price
  // comparisons don't keep counting a deleted ticket.
  const borradas = await sql`
    DELETE FROM product_purchases WHERE trip_id = ${id} AND user_id = ${user.userId}
    RETURNING product_id
  `;
  const rows = await sql`DELETE FROM shopping_trips WHERE id = ${id} AND user_id = ${user.userId} RETURNING id`;
  if (!rows.length) return notFound();
  // Sus productos vuelven al precio de la compra anterior; si no les queda
  // ninguna, lo pierden. Sin esto el precio del ticket borrado se quedaba en la
  // tarjeta para siempre: así nacieron los de ALL y Paprika.
  await refreshLastPurchase(
    user.userId,
    (borradas as Array<{ product_id: string }>).map((r) => String(r.product_id)),
    { quitarSiNoQueda: true },
  );
  // Borrar un ticket también mueve las cifras: si no se avisa, «Más comprados»
  // sigue contando productos de una compra que ya no existe.
  revalidateAfterPurchase();
  return new NextResponse(null, { status: 204 });
}
