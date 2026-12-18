import { getSession } from './session';
import { sql } from './db';
import { syncFaltantesToList } from './shopping-list-sync';
import { daysUntilNextDue, nextDueDate } from './payment-cycle';
import { buildPaymentAggregates, EMPTY_AGGREGATES, type PaidRecordInput, type PaymentAggregates } from './payment-aggregates';
import { ensureTripSplitsSchema, ensureExpenseKindSchema, ensureExpenseScopeSchema, ensureProductSharingSchema, ensureProductAliasSchema, ensureListSkipSchema } from './ensure-schema';
import { normalizeShare } from './expense-scope';
import { normalizeAnchorMonth, normalizeFrequency } from './payment-frequency';
import { pausadoDesde, pausasDeFila, pausasGuardadas } from './pausa-pagos';
import { normalizeExpenseKind } from './expense-kind';
import { randomUUID } from 'node:crypto';
import { ensureLastPurchaseFresh, refreshLastPurchase } from './last-purchase';

interface PushSubscriptionJSON {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}

import type {
  AllocationStrategy,
  CreateShoppingTripDto,
  CreateShoppingTripResponse,
  CreatePaymentDto,
  CreateProductDto,
  MonthlyPayment,
  PaymentRecord,
  Product,
  ProductPurchase,
  ShoppingListItem,
  ShoppingTrip,
  ShoppingTripDetail,
  StockLevel,
  UpdateProductDto,
} from '@foody/types';

/** Lo mínimo que el buscador rápido necesita de un producto — sin la foto. */
export interface PaletteProduct {
  id: string;
  name: string;
  category: string | null;
}

async function getUserHousehold(userId: string): Promise<string | null> {
  const rows = await sql`SELECT household_id FROM users WHERE id = ${userId} LIMIT 1`;
  return (rows[0] as { household_id: string | null } | undefined)?.household_id ?? null;
}

async function getAuthContext() {
  const session = await getSession();
  if (!session.isLoggedIn || !session.userId) throw new Error('Not authenticated');
  const householdId = await getUserHousehold(session.userId);
  return { userId: session.userId, householdId };
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asInteger(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asIsoString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string | number | Date).toISOString();
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function getProductStatus(stockLevel: StockLevel): Product['status'] {
  if (stockLevel === 'empty') return 'empty';
  if (stockLevel === 'half') return 'low';
  return 'ok';
}

function mapProduct(row: Record<string, unknown>): Product {
  const stockLevel = (row.stock_level as StockLevel | undefined) ?? 'full';
  return {
    id: String(row.id),
    name: asText(row.name),
    description: (row.description as string | null | undefined) ?? null,
    photoUrl: (row.photo_url as string | null | undefined) ?? null,
    category: (row.category as string | null | undefined) ?? null,
    currentQuantity: asNumber(row.current_quantity),
    minQuantity: asNumber(row.min_quantity, 1),
    unit: asText(row.unit, 'units'),
    stockLevel,
    isRunningLow: Boolean(row.is_running_low),
    needsShopping: Boolean(row.needs_shopping),
    status: getProductStatus(stockLevel),
    userId: String(row.user_id),
    isPrivate: Boolean(row.is_private),
    createdAt: asIsoString(row.created_at),
    updatedAt: asIsoString(row.updated_at),
    lastPurchasePrice: row.last_purchase_price == null ? null : asNumber(row.last_purchase_price),
    lastPurchaseDate: row.last_purchase_date == null ? null : asIsoString(row.last_purchase_date),
    avgPrice: row.avg_price == null ? null : asNumber(row.avg_price),
    totalSpent: asNumber(row.total_spent),
    totalPurchasedQty: asNumber(row.total_purchased_qty),
    currency: asText(row.currency, 'USD'),
  };
}

function mapProductPurchase(row: Record<string, unknown>): ProductPurchase {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    productName: row.product_name ? asText(row.product_name) : undefined,
    quantity: asNumber(row.quantity),
    unitPrice: row.unit_price == null ? null : asNumber(row.unit_price),
    totalPrice: row.total_price == null ? null : asNumber(row.total_price),
    priceSource: (row.price_source as ProductPurchase['priceSource'] | undefined) ?? 'unknown',
    currency: asText(row.currency, 'USD'),
    purchasedAt: asIsoString(row.purchased_at),
    storeId: (row.store_id as string | null | undefined) ?? null,
    storeName: (row.store_name as string | null | undefined) ?? null,
    tripId: (row.trip_id as string | null | undefined) ?? null,
    userId: String(row.user_id),
    createdAt: asIsoString(row.created_at),
  };
}

function getCurrentMonthYear() {
  const now = new Date();
  return { month: now.getMonth() + 1, year: now.getFullYear() };
}

function mapPaymentRecord(row: Record<string, unknown>): PaymentRecord {
  return {
    id: String(row.id),
    paymentId: String(row.payment_id),
    month: asInteger(row.month),
    year: asInteger(row.year),
    paidAt: row.paid_at == null ? null : asIsoString(row.paid_at),
    amount: asNumber(row.amount),
    actualAmount: row.actual_amount == null ? null : asNumber(row.actual_amount),
    paymentMethod: (row.payment_method as PaymentRecord['paymentMethod'] | null | undefined) ?? null,
    bankAccount: (row.bank_account as string | null | undefined) ?? null,
    notes: (row.notes as string | null | undefined) ?? null,
    status: (row.status as PaymentRecord['status'] | undefined) ?? 'pending',
    userId: String(row.user_id),
    createdAt: asIsoString(row.created_at),
  };
}

function mapMonthlyPayment(
  row: Record<string, unknown>,
  currentRecord?: PaymentRecord,
  aggregates?: PaymentAggregates,
): MonthlyPayment {
  const dueDay = asInteger(row.due_day, 1);
  const frequency = normalizeFrequency(row.frequency);
  const anchorMonth = normalizeAnchorMonth(row.anchor_month, frequency);
  const aggr = aggregates ?? { ...EMPTY_AGGREGATES, isPaidThisMonth: currentRecord?.status === 'paid' };
  const isPaidThisMonth = aggr.isPaidThisMonth;
  return {
    id: String(row.id),
    name: asText(row.name),
    description: (row.description as string | null | undefined) ?? null,
    amount: asNumber(row.amount),
    currency: asText(row.currency, 'USD'),
    dueDay,
    frequency,
    anchorMonth,
    category: ((row.category as string | null | undefined) ?? 'other'),
    isActive: row.is_active == null ? true : Boolean(row.is_active),
    notificationDaysBefore: asInteger(row.notification_days_before, 1),
    isVariableAmount: Boolean(row.is_variable_amount),
    isAutoPay: Boolean(row.is_auto_pay),
    businessShare: normalizeShare(row.business_share),
    paymentMethod: (row.payment_method as MonthlyPayment['paymentMethod'] | null | undefined) ?? null,
    bankName: (row.bank_name as string | null | undefined) ?? null,
    accountLast4: (row.account_last4 as string | null | undefined) ?? null,
    userId: String(row.user_id),
    createdAt: asIsoString(row.created_at),
    updatedAt: asIsoString(row.updated_at),
    isPaidThisMonth,
    cicloPagado: aggr.cicloPagado,
    // Cycle-aware: once paid this month, the countdown restarts toward next month's due day.
    // Con la frecuencia, como en /api/payments: sin ella, un seguro semestral
    // pagado en octubre decía «próximo pago en noviembre» en vez de abril.
    daysUntilDue: daysUntilNextDue(dueDay, isPaidThisMonth, new Date(), frequency, anchorMonth, aggr.cicloPagado),
    nextDueDate: nextDueDate(dueDay, isPaidThisMonth, new Date(), frequency, anchorMonth, aggr.cicloPagado).toISOString(),
    currentRecord,
    snoozedUntil: row.snoozed_until === null || row.snoozed_until === undefined ? null : new Date(row.snoozed_until as string | number | Date).toISOString(),
    pausedAt: pausadoDesde(row.paused_at),
    pausas: pausasGuardadas(row.pausas),
    missedMonths: aggr.missedMonths,
    accumulatedDebt: aggr.accumulatedDebt,
    unpaidMonths: aggr.unpaidMonths,
    totalPaidAllTime: aggr.totalPaidAllTime,
    paidCountAllTime: aggr.paidCountAllTime,
    lastPaidAt: aggr.lastPaidAt,
  };
}

function mapShoppingTrip(row: Record<string, unknown>): ShoppingTrip {
  return {
    id: String(row.id),
    storeId: (row.store_id as string | null | undefined) ?? null,
    storeName: (row.store_name as string | null | undefined) ?? null,
    purchasedAt: asIsoString(row.date),
    totalAmount: asNumber(row.total_spent),
    currency: asText(row.currency, 'USD'),
    allocationStrategy: (row.allocation_strategy as AllocationStrategy | undefined) ?? 'manual_partial',
    receiptPhotoUrl: (row.receipt_photo_url as string | null | undefined) ?? null,
    notes: (row.notes as string | null | undefined) ?? null,
    kind: normalizeExpenseKind(row.kind),
    // Sin esto, Compras no puede separar lo personal de lo del negocio: la
    // columna existe en la base desde hace tiempo, pero se quedaba aquí.
    businessShare: normalizeShare(row.business_share),
    // Ausente (una base sin la columna todavía) = pagado de la cuenta, que es
    // lo que la app suponía antes de existir la marca.
    paidWithCredit: row.paid_with_credit === true,
    // Solo viene cuando la consulta lo pide; sin él, el ticket entero es de su
    // tipo, que es exactamente lo que era antes de existir el reparto.
    ...(row.split_total === undefined ? {} : { splitTotal: asNumber(row.split_total) }),
    userId: String(row.user_id),
    createdAt: asIsoString(row.created_at),
    updatedAt: asIsoString(row.updated_at),
  };
}

function mapShoppingListItem(row: Record<string, unknown>): ShoppingListItem {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    product: {
      id: String(row.product_id),
      name: asText(row.product_name),
      description: (row.product_description as string | null | undefined) ?? null,
      photoUrl: (row.product_photo_url as string | null | undefined) ?? null,
      category: (row.product_category as string | null | undefined) ?? null,
      currentQuantity: asNumber(row.product_current_quantity),
      minQuantity: asNumber(row.product_min_quantity, 1),
      unit: asText(row.product_unit, 'units'),
      stockLevel: (row.product_stock_level as StockLevel | undefined) ?? 'full',
      isRunningLow: Boolean(row.product_is_running_low),
      needsShopping: Boolean(row.product_needs_shopping),
      status: getProductStatus((row.product_stock_level as StockLevel | undefined) ?? 'full'),
      userId: asText(row.product_user_id, String(row.user_id)),
      isPrivate: Boolean(row.product_is_private),
      createdAt: row.product_created_at ? asIsoString(row.product_created_at) : asIsoString(row.created_at),
      updatedAt: row.product_updated_at ? asIsoString(row.product_updated_at) : asIsoString(row.updated_at),
      lastPurchasePrice: row.product_last_purchase_price == null ? null : asNumber(row.product_last_purchase_price),
      lastPurchaseDate: row.product_last_purchase_date == null ? null : asIsoString(row.product_last_purchase_date),
      avgPrice: row.product_avg_price == null ? null : asNumber(row.product_avg_price),
      totalSpent: asNumber(row.product_total_spent),
      totalPurchasedQty: asNumber(row.product_total_purchased_qty),
      currency: asText(row.product_currency, 'USD'),
    },
    quantityNeeded: asNumber(row.quantity_needed, 1),
    isInCart: Boolean(row.is_in_cart),
    isPurchased: Boolean(row.is_purchased),
    userId: String(row.user_id),
    createdAt: asIsoString(row.created_at),
    updatedAt: asIsoString(row.updated_at),
  };
}

// ─── Products ─────────────────────────────────────────────────────────────────
/** Un alias aprendido, reducido a lo que el emparejador de recibos compara. */
export interface ProductAliasLookup {
  readonly productId: string;
  readonly aliasNorm: string;
}

export const api = {
  products: {
    list: async (): Promise<Product[]> => {
      const { userId, householdId } = await getAuthContext();
      await ensureProductSharingSchema();
      // Una vez por arranque: recupera el precio de la tarjeta que las vías
      // viejas no escribieron. Ver last-purchase.ts.
      await ensureLastPurchaseFresh(userId);
      // Shared pantry: I always see all of MY OWN products (private or not),
      // PLUS non-private products shared by other members of my household.
      // The user_id clause guarantees my own products can never disappear, even
      // legacy rows whose household_id is still NULL.
      const rows = householdId
        ? await sql`
            SELECT * FROM products
            WHERE user_id = ${userId}
               OR (household_id = ${householdId} AND is_private = false)
            ORDER BY name ASC
          `
        : await sql`SELECT * FROM products WHERE user_id = ${userId} ORDER BY name ASC`;
      return rows.map((row) => mapProduct(row as Record<string, unknown>));
    },
    /**
     * Versión ligera para el buscador de la cabecera: nombre y categoría de
     * TODOS los productos.
     *
     * Existe porque el layout de la app corre en CADA página: usar list() aquí
     * arrastraba la tabla entera —incluida la foto en base64 de cada fila— en
     * cada navegación a Presupuesto, Pagos, Stats… Eso solo agotó la cuota de
     * transferencia de Neon. Aquí se piden 3 columnas y nunca la foto.
     *
     * Tuvo además un `LIMIT 50` por orden alfabético, y eso fue un error: al
     * pasar de 50 productos, todo lo que iba después de «Marketside Bacon
     * Caesar» dejó de existir para el buscador. El usuario agregaba «Remolachas»
     * o «Queso blanco», los buscaba y no salían. El tope no ahorraba nada que
     * importara —tres columnas cortas por fila son unos 60 bytes— y escondía la
     * mitad de la despensa sin avisar. Si algún día la lista pesa de verdad, lo
     * que toca es cargarla al abrir el buscador, no recortarla.
     */
    listForPalette: async (): Promise<PaletteProduct[]> => {
      const { userId, householdId } = await getAuthContext();
      await ensureProductSharingSchema();
      const rows = householdId
        ? await sql`
            SELECT id, name, category FROM products
            WHERE user_id = ${userId}
               OR (household_id = ${householdId} AND is_private = false)
            ORDER BY name ASC
          `
        : await sql`
            SELECT id, name, category FROM products
            WHERE user_id = ${userId}
            ORDER BY name ASC
          `;
      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.name ?? ''),
        category: (row.category as string | null) ?? null,
      }));
    },
    /**
     * Igual que list(), pero sin la columna photo_url.
     *
     * Para las pantallas que solo necesitan elegir productos de una lista
     * (registrar un ticket, ver su detalle): la foto en base64 es la columna
     * más pesada con diferencia y ahí no se dibuja ninguna imagen.
     * `photoUrl` sale como null, así que el tipo Product se mantiene intacto.
     */
    listWithoutPhotos: async (): Promise<Product[]> => {
      const { userId, householdId } = await getAuthContext();
      await ensureProductSharingSchema();
      const rows = householdId
        ? await sql`
            SELECT id, name, description, category, current_quantity, min_quantity,
                   unit, is_running_low, needs_shopping, stock_level, household_id,
                   user_id, is_private, created_at, updated_at
            FROM products
            WHERE user_id = ${userId}
               OR (household_id = ${householdId} AND is_private = false)
            ORDER BY name ASC
          `
        : await sql`
            SELECT id, name, description, category, current_quantity, min_quantity,
                   unit, is_running_low, needs_shopping, stock_level, household_id,
                   user_id, is_private, created_at, updated_at
            FROM products
            WHERE user_id = ${userId}
            ORDER BY name ASC
          `;
      return rows.map((row) => mapProduct(row as Record<string, unknown>));
    },
    runningLow: async (): Promise<Product[]> => {
      const { userId } = await getAuthContext();
      const rows = await sql`SELECT * FROM products WHERE user_id = ${userId} AND (needs_shopping = true OR is_running_low = true) ORDER BY name ASC`;
      return rows.map((row) => mapProduct(row as Record<string, unknown>));
    },
    get: async (id: string) => {
      const { userId, householdId } = await getAuthContext();
      await ensureProductSharingSchema();
      // Same rule as list(): my own products, plus products shared with me by
      // my household — otherwise "Editar" on a shared card would 404.
      const rows = householdId
        ? await sql`
            SELECT * FROM products
            WHERE id = ${id}
              AND (user_id = ${userId} OR (household_id = ${householdId} AND is_private = false))
            LIMIT 1
          `
        : await sql`SELECT * FROM products WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
      return rows[0] ? mapProduct(rows[0] as Record<string, unknown>) : null;
    },
    create: async (data: CreateProductDto) => {
      const { userId, householdId } = await getAuthContext();
      const id = randomUUID();
      const rows = await sql`
        INSERT INTO products (id, name, description, photo_url, category, current_quantity, min_quantity, unit, stock_level, is_running_low, needs_shopping, user_id, household_id, created_at, updated_at)
        VALUES (${id}, ${data.name}, ${data.description ?? null}, ${data.photoUrl ?? null}, ${data.category ?? null}, ${data.currentQuantity ?? 0}, ${data.minQuantity ?? 1}, ${data.unit ?? 'units'}, 'full', false, false, ${userId}, ${householdId}, NOW(), NOW())
        RETURNING *
      `;
      return mapProduct(rows[0] as Record<string, unknown>);
    },
    update: async (id: string, data: UpdateProductDto) => {
      const { userId } = await getAuthContext();
      const rows = await sql`
        UPDATE products SET
          name = COALESCE(${data.name ?? null}, name),
          description = COALESCE(${data.description ?? null}, description),
          category = COALESCE(${data.category ?? null}, category),
          current_quantity = COALESCE(${data.currentQuantity ?? null}, current_quantity),
          min_quantity = COALESCE(${data.minQuantity ?? null}, min_quantity),
          unit = COALESCE(${data.unit ?? null}, unit),
          updated_at = NOW()
        WHERE id = ${id} AND user_id = ${userId} RETURNING *
      `;
      return mapProduct(rows[0] as Record<string, unknown>);
    },
    markLow: async (id: string) => {
      const { userId } = await getAuthContext();
      const rows = await sql`UPDATE products SET stock_level='half', stock_updated_at = NOW(), is_running_low=true, needs_shopping=true, updated_at=NOW() WHERE id=${id} RETURNING *`;
      await sql`INSERT INTO shopping_list_items (id, product_id, user_id, created_at, updated_at) VALUES (gen_random_uuid(), ${id}, ${userId}, NOW(), NOW()) ON CONFLICT DO NOTHING`;
      return mapProduct(rows[0] as Record<string, unknown>);
    },
    markOk: async (id: string) => {
      const { userId } = await getAuthContext();
      const rows = await sql`UPDATE products SET stock_level='full', stock_updated_at = NOW(), is_running_low=false, needs_shopping=false, updated_at=NOW() WHERE id=${id} RETURNING *`;
      await sql`DELETE FROM shopping_list_items WHERE product_id=${id} AND user_id=${userId}`;
      return mapProduct(rows[0] as Record<string, unknown>);
    },
    setStockLevel: async (id: string, level: StockLevel) => {
      const { userId } = await getAuthContext();
      const isRunningLow = level !== 'full';
      const needsShopping = level === 'empty';
      const rows = await sql`UPDATE products SET stock_level=${level}, stock_updated_at = NOW(), is_running_low=${isRunningLow}, needs_shopping=${needsShopping}, updated_at=NOW() WHERE id=${id} RETURNING *`;
      if (level === 'full') {
        await sql`DELETE FROM shopping_list_items WHERE product_id=${id} AND user_id=${userId}`;
      } else {
        await sql`INSERT INTO shopping_list_items (id, product_id, user_id, created_at, updated_at) VALUES (gen_random_uuid(), ${id}, ${userId}, NOW(), NOW()) ON CONFLICT DO NOTHING`;
      }
      return mapProduct(rows[0] as Record<string, unknown>);
    },
    delete: async (id: string) => {
      const { userId } = await getAuthContext();
      await sql`DELETE FROM products WHERE id = ${id} AND user_id = ${userId}`;
    },
    getUploadUrl: async (_fileName: string, _contentType: string) => {
      // File upload requires Supabase Storage — not yet configured
      throw new Error('File upload not configured');
    },
    registerPurchase: async (id: string, data: import('@foody/types').CreatePurchaseDto) => {
      const { userId, householdId } = await getAuthContext();
      const purchaseId = randomUUID();
      const unitPrice = data.unitPrice ?? (data.totalPrice! / data.quantity);
      const totalPrice = data.totalPrice ?? (unitPrice * data.quantity);
      const purchaseRows = await sql`
        INSERT INTO product_purchases (id, product_id, quantity, unit_price, total_price, price_source, currency, purchased_at, user_id, household_id, created_at)
        VALUES (${purchaseId}, ${id}, ${data.quantity}, ${unitPrice}, ${totalPrice}, 'manual', ${data.currency ?? 'USD'}, ${data.purchasedAt ?? new Date().toISOString()}, ${userId}, ${householdId}, NOW())
        RETURNING *
      `;
      // El precio de la tarjeta, con la regla de todas las vías: last-purchase.ts.
      await refreshLastPurchase(userId, [id]);
      const rows = await sql`UPDATE products SET current_quantity=current_quantity+${data.quantity}, stock_level='full', stock_updated_at = NOW(), is_running_low=false, needs_shopping=false, updated_at=NOW() WHERE id=${id} RETURNING *`;
      await sql`DELETE FROM shopping_list_items WHERE product_id=${id} AND user_id=${userId}`;
      return {
        product: mapProduct(rows[0] as Record<string, unknown>),
        purchase: mapProductPurchase(purchaseRows[0] as Record<string, unknown>),
      };
    },
    listPurchases: async (id: string) => {
      const rows = await sql`SELECT * FROM product_purchases WHERE product_id = ${id} ORDER BY purchased_at DESC`;
      return rows.map((row) => mapProductPurchase(row as Record<string, unknown>));
    },
    deletePurchase: async (id: string, purchaseId: string) => {
      await sql`DELETE FROM product_purchases WHERE id = ${purchaseId}`;
      const rows = await sql`SELECT * FROM products WHERE id = ${id} LIMIT 1`;
      return mapProduct(rows[0] as Record<string, unknown>);
    },
  },
  shoppingList: {
    get: async () => {
      const { userId, householdId } = await getAuthContext();
      // Todo faltante tiene fila ANTES de leer: sin esto Casa contaba 6 y Súper
      // enseñaba 4. Ver `shopping-list-sync.ts`.
      await syncFaltantesToList(userId, householdId);
      // DISTINCT ON (product_id) collapses any duplicate rows for the same
      // product (e.g. created by rapid stock-level changes) so the shopping
      // list never shows the same product twice. We keep the row that is in
      // the cart if any, otherwise the oldest one.
      const rows = await sql`
        SELECT * FROM (
          SELECT DISTINCT ON (sli.product_id)
            sli.*,
            p.name       as product_name,
            p.description as product_description,
            p.photo_url  as product_photo_url,
            p.category   as product_category,
            p.current_quantity as product_current_quantity,
            p.min_quantity     as product_min_quantity,
            p.unit             as product_unit,
            p.stock_level      as product_stock_level,
            p.is_running_low   as product_is_running_low,
            p.needs_shopping   as product_needs_shopping,
            p.user_id          as product_user_id,
            p.created_at       as product_created_at,
            p.updated_at       as product_updated_at
          FROM shopping_list_items sli
          LEFT JOIN products p ON sli.product_id = p.id
          WHERE sli.user_id = ${userId} AND sli.is_purchased = false
            -- Self-heal stale rows: a product that is fully stocked and not
            -- flagged as needed must never show in Modo Supermercado.
            AND (p.id IS NULL OR p.stock_level <> 'full' OR p.needs_shopping = true)
            -- Apartado con «No estaba en el súper»: fuera hasta cerrar la compra.
            AND (sli.skipped_until IS NULL OR sli.skipped_until <= NOW())
          ORDER BY sli.product_id, sli.is_in_cart DESC, sli.created_at ASC
        ) t
        ORDER BY t.created_at DESC
      `;
      return rows.map((row) => mapShoppingListItem(row as Record<string, unknown>));
    },
    /**
     * Lo apartado hoy con «No estaba en el súper».
     *
     * Casa sigue contándolo como faltante —es la promesa del aviso— y Súper no
     * lo enseña hasta cerrar la compra, así que durante la compra las dos
     * pantallas cuentan distinto. Súper lo nombra al pie para que esa
     * diferencia se vea y se explique sola, en vez de parecer un error.
     */
    skipped: async (): Promise<Array<{ productId: string; name: string }>> => {
      const { userId } = await getAuthContext();
      await ensureListSkipSchema();
      const rows = await sql`
        SELECT sli.product_id, p.name
        FROM shopping_list_items sli
        JOIN products p ON p.id = sli.product_id
        WHERE sli.user_id = ${userId} AND sli.skipped_until > NOW()
        ORDER BY p.name ASC
      `;
      return (rows as Array<{ product_id: string; name: string }>).map((r) => ({
        productId: String(r.product_id),
        name: String(r.name ?? ''),
      }));
    },
    /** Product ids the user already grabbed at the store (is_in_cart). Casa
     * hides these from the "faltantes" sections so the pantry reflects the
     * shopping trip in progress. */
    inCartProductIds: async (): Promise<string[]> => {
      const { userId } = await getAuthContext();
      const rows = await sql`
        SELECT product_id FROM shopping_list_items
        WHERE user_id = ${userId} AND is_in_cart = true
      `;
      return (rows as { product_id: string }[]).map((r) => String(r.product_id));
    },
    /**
     * «Más comprados»: lo que se repite, para anticipar la próxima compra.
     *
     * Cuenta TICKETS y no unidades a propósito: para predecir cuándo toca
     * reponer importa cada cuánto se compra algo, no si ese día cayeron tres
     * paquetes o uno.
     *
     * Va filtrado por `kind = 'grocery'` como toda consulta de despensa (ver
     * expense-kind-split): sin el filtro, una cena en un restaurante o una
     * caja de pastillas entraban en la lista de «productos más comprados» de
     * la cocina. `ensureExpenseKindSchema` antes de usar la columna, o en un
     * arranque en frío revienta con «column kind does not exist».
     */
    frequent: async () => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const rows = await sql`
        SELECT pp.product_id AS "productId",
               p.name,
               p.photo_url AS "photoUrl",
               COUNT(*) AS purchases,
               MAX(pp.purchased_at) AS "lastPurchasedAt"
        FROM product_purchases pp
        JOIN products p ON pp.product_id = p.id
        LEFT JOIN shopping_trips t ON t.id = pp.trip_id
        WHERE pp.user_id = ${userId}
          AND (pp.trip_id IS NULL OR t.kind = 'grocery')
        GROUP BY pp.product_id, p.name, p.photo_url
        ORDER BY purchases DESC, MAX(pp.purchased_at) DESC
        LIMIT 10
      `;
      return rows.map((row) => ({
        productId: String(row.productId),
        name: asText(row.name),
        photoUrl: (row.photoUrl as string | null | undefined) ?? null,
        purchases: asInteger(row.purchases),
        lastPurchasedAt: asIsoString(row.lastPurchasedAt),
      }));
    },
    lastPurchases: async (): Promise<{ productId: string; purchasedAt: string; storeName: string | null }[]> => {
      const { userId } = await getAuthContext();
      const rows = await sql`
        SELECT DISTINCT ON (pp.product_id)
          pp.product_id  AS "productId",
          pp.purchased_at AS "purchasedAt",
          pp.store_name  AS "storeName"
        FROM product_purchases pp
        WHERE pp.user_id = ${userId}
        ORDER BY pp.product_id, pp.purchased_at DESC
      `;
      return (rows as { productId: string; purchasedAt: string; storeName: string | null }[]).map((r) => ({
        productId: String(r.productId),
        purchasedAt: asIsoString(r.purchasedAt),
        storeName: (r.storeName as string | null | undefined) ?? null,
      }));
    },
    toggleCart: async (id: string) => {
      const rows = await sql`UPDATE shopping_list_items SET in_cart = NOT in_cart WHERE id = ${id} RETURNING *`;
      return rows[0];
    },
    /** Gasto en COMIDA de casa (super). Comer fuera es otra cosa y va al plan. */
    monthlyFoodSpending: async (): Promise<{ currentTotal: number; previousTotal: number; purchaseCount: number }> => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      // Igual que byStore/presupuesto: el total_spent de cada ticket es la
      // cifra autoritativa (un ticket sin items vinculados cuenta completo),
      // más las compras sueltas sin ticket agrupadas por sesión. Sumar
      // product_purchases a secas dejaba el mes en $0 con tickets sin items.
      const rows = await sql`
        SELECT
          SUM(CASE WHEN d >= DATE_TRUNC('month', NOW()) THEN total ELSE 0 END) AS current_total,
          SUM(CASE WHEN d >= DATE_TRUNC('month', NOW()) - INTERVAL '1 month'
                    AND d < DATE_TRUNC('month', NOW()) THEN total ELSE 0 END) AS prev_total,
          COUNT(*) AS purchase_count
        FROM (
          SELECT date AS d, amount AS total
          FROM trip_kind_amounts WHERE user_id = ${userId} AND kind = 'grocery'
          UNION ALL
          SELECT purchased_at AS d, SUM(COALESCE(total_price, unit_price * quantity, 0)) AS total
          FROM product_purchases
          WHERE user_id = ${userId} AND trip_id IS NULL
          GROUP BY purchased_at, COALESCE(store_name, '')
        ) visits
        WHERE d >= DATE_TRUNC('month', NOW()) - INTERVAL '1 month'
      `;
      const row = rows[0] as { current_total: unknown; prev_total: unknown; purchase_count: unknown } | undefined;
      return {
        currentTotal: asNumber(row?.current_total),
        previousTotal: asNumber(row?.prev_total),
        purchaseCount: asInteger(row?.purchase_count),
      };
    },
  },
  payments: {
    list: async (): Promise<MonthlyPayment[]> => {
      const { userId } = await getAuthContext();
      const { month, year } = getCurrentMonthYear();
      const [payments, records, paidRows] = await Promise.all([
        sql`SELECT * FROM monthly_payments WHERE user_id = ${userId} AND is_active = true ORDER BY due_day ASC`,
        sql`SELECT * FROM payment_records WHERE user_id = ${userId} AND month = ${month} AND year = ${year}`,
        sql`SELECT payment_id, month, year, amount, actual_amount, paid_at FROM payment_records WHERE user_id = ${userId} AND status = 'paid'`,
      ]);
      const recordMap = new Map(
        records.map((row) => {
          const record = mapPaymentRecord(row as Record<string, unknown>);
          return [record.paymentId, record] as const;
        }),
      );
      const paidByPayment = new Map<string, PaidRecordInput[]>();
      for (const row of paidRows) {
        const pid = String(row.payment_id);
        const list = paidByPayment.get(pid) ?? [];
        list.push({
          month: asInteger(row.month),
          year: asInteger(row.year),
          amount: asNumber(row.amount),
          actualAmount: row.actual_amount == null ? null : asNumber(row.actual_amount),
          paidAt: row.paid_at == null ? null : asIsoString(row.paid_at),
        });
        paidByPayment.set(pid, list);
      }

      return payments.map((row) => {
        const paymentRow = row as Record<string, unknown>;
        const paymentId = String(paymentRow.id);
        // La frecuencia decide QUE meses cuentan: sin ella, un recibo
        // semestral acumulaba cinco atrasos falsos por cada cobro real.
        const frecuencia = normalizeFrequency(paymentRow.frequency);
        const aggregates = buildPaymentAggregates({
          createdAt: new Date(paymentRow.created_at as string),
          dueDay: asInteger(paymentRow.due_day, 1),
          amount: asNumber(paymentRow.amount),
          paidRecords: paidByPayment.get(paymentId) ?? [],
          frequency: frecuencia,
          anchorMonth: normalizeAnchorMonth(paymentRow.anchor_month, frecuencia),
          pausas: pausasDeFila(paymentRow),
        });
        return mapMonthlyPayment(paymentRow, recordMap.get(paymentId), aggregates);
      });
    },
    byCategory: async () => {
      const { userId } = await getAuthContext();
      // Un recibo en pausa no es un gasto del mes (lib/pausa-pagos.ts).
      await ensureExpenseScopeSchema();
      const rows = await sql`
        SELECT COALESCE(category, 'other') as category, SUM(amount) as total, COUNT(id) as count
        FROM monthly_payments
        WHERE user_id = ${userId} AND is_active = true AND paused_at IS NULL
        GROUP BY category
        ORDER BY total DESC
      `;
      return rows.map((row) => ({
        category: String(row.category ?? 'other'),
        total: asNumber(row.total),
        count: asInteger(row.count),
      }));
    },
    get: async (id: string) => {
      const { userId } = await getAuthContext();
      const rows = await sql`SELECT * FROM monthly_payments WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
      if (!rows[0]) return null;

      const { month, year } = getCurrentMonthYear();
      const records = await sql`SELECT * FROM payment_records WHERE payment_id = ${id} AND user_id = ${userId} AND month = ${month} AND year = ${year} LIMIT 1`;
      const currentRecord = records[0] ? mapPaymentRecord(records[0] as Record<string, unknown>) : undefined;
      return mapMonthlyPayment(rows[0] as Record<string, unknown>, currentRecord);
    },
    create: async (data: CreatePaymentDto) => {
      const { userId } = await getAuthContext();
      const id = randomUUID();
      const rows = await sql`
        INSERT INTO monthly_payments (id, name, description, amount, currency, due_day, category, is_active, notification_days_before, payment_method, bank_name, account_last4, user_id, created_at, updated_at)
        VALUES (${id}, ${data.name}, ${data.description ?? null}, ${data.amount}, ${data.currency ?? 'USD'}, ${data.dueDay}, ${data.category ?? null}, true, ${data.notificationDaysBefore ?? 3}, ${data.paymentMethod ?? null}, ${data.bankName ?? null}, ${data.accountLast4 ?? null}, ${userId}, NOW(), NOW())
        RETURNING *
      `;
      return mapMonthlyPayment(rows[0] as Record<string, unknown>);
    },
    update: async (id: string, data: Partial<CreatePaymentDto>) => {
      const { userId } = await getAuthContext();
      const rows = await sql`
        UPDATE monthly_payments SET
          name = COALESCE(${data.name ?? null}, name),
          description = COALESCE(${data.description ?? null}, description),
          amount = COALESCE(${data.amount ?? null}, amount),
          currency = COALESCE(${data.currency ?? null}, currency),
          due_day = COALESCE(${data.dueDay ?? null}, due_day),
          category = COALESCE(${data.category ?? null}, category),
          notification_days_before = COALESCE(${data.notificationDaysBefore ?? null}, notification_days_before),
          payment_method = COALESCE(${data.paymentMethod ?? null}, payment_method),
          bank_name = COALESCE(${data.bankName ?? null}, bank_name),
          account_last4 = COALESCE(${data.accountLast4 ?? null}, account_last4),
          updated_at = NOW()
        WHERE id = ${id} AND user_id = ${userId} RETURNING *
      `;
      return mapMonthlyPayment(rows[0] as Record<string, unknown>);
    },
    markPaid: async (id: string) => {
      const { userId } = await getAuthContext();
      const paymentRows = await sql`SELECT * FROM monthly_payments WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
      if (!paymentRows[0]) throw new Error('Payment not found');

      const payment = paymentRows[0] as Record<string, unknown>;
      const { month, year } = getCurrentMonthYear();
      const rows = await sql`
        INSERT INTO payment_records (id, payment_id, month, year, paid_at, amount, status, user_id, created_at)
        VALUES (gen_random_uuid(), ${id}, ${month}, ${year}, NOW(), ${asNumber(payment.amount)}, 'paid', ${userId}, NOW())
        ON CONFLICT (payment_id, month, year)
        DO UPDATE SET status = 'paid', paid_at = NOW(), amount = EXCLUDED.amount
        RETURNING *
      `;
      return mapPaymentRecord(rows[0] as Record<string, unknown>);
    },
    markUnpaid: async (id: string) => {
      const { userId } = await getAuthContext();
      const { month, year } = getCurrentMonthYear();
      await sql`DELETE FROM payment_records WHERE payment_id = ${id} AND user_id = ${userId} AND month = ${month} AND year = ${year}`;
    },
    delete: async (id: string) => {
      const { userId } = await getAuthContext();
      await sql`DELETE FROM monthly_payments WHERE id = ${id} AND user_id = ${userId}`;
    },
  },
  users: {
    me: async () => {
      const { userId } = await getAuthContext();
      const rows = await sql`SELECT * FROM users WHERE id = ${userId} LIMIT 1`;
      return rows[0] ?? null;
    },
    updateMe: async (data: { name?: string; pushSubscription?: PushSubscriptionJSON | null }) => {
      const { userId } = await getAuthContext();
      const pushSubJson = data.pushSubscription === undefined ? null : JSON.stringify(data.pushSubscription);
      const rows = await sql`
        UPDATE users SET name = COALESCE(${data.name ?? null}, name), push_subscription = COALESCE(${pushSubJson}::jsonb, push_subscription), updated_at = NOW()
        WHERE id = ${userId} RETURNING *
      `;
      return rows[0];
    },
  },
  households: {
    me: async () => {
      const { userId, householdId } = await getAuthContext();
      if (!householdId) return { household: null, members: [], isOwner: false };
      const hhRows = await sql`SELECT * FROM households WHERE id = ${householdId} LIMIT 1`;
      const household = hhRows[0] as { id: string; name: string; owner_id: string } | undefined;
      if (!household) return { household: null, members: [], isOwner: false };
      const members = await sql`SELECT id, name, email, avatar_url as "avatarUrl" FROM users WHERE household_id = ${householdId}`;
      return { household: { id: household.id, name: household.name, ownerId: household.owner_id }, members, isOwner: household.owner_id === userId };
    },
    create: async (name: string) => {
      const { userId } = await getAuthContext();
      const id = randomUUID();
      await sql`INSERT INTO households (id, name, owner_id, created_at, updated_at) VALUES (${id}, ${name}, ${userId}, NOW(), NOW())`;
      await sql`UPDATE users SET household_id = ${id} WHERE id = ${userId}`;
      return { id, name, ownerId: userId };
    },
    createInvite: async () => {
      const { householdId } = await getAuthContext();
      if (!householdId) throw new Error('No household');
      const code = randomUUID().replaceAll('-', '').substring(0, 8).toUpperCase();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await sql`INSERT INTO household_invites (id, household_id, code, expires_at, created_at) VALUES (gen_random_uuid(), ${householdId}, ${code}, ${expiresAt}, NOW())`;
      return { code, expiresAt };
    },
    join: async (code: string) => {
      const { userId } = await getAuthContext();
      const invites = await sql`SELECT * FROM household_invites WHERE code = ${code} AND expires_at > NOW() AND used_at IS NULL LIMIT 1`;
      if (!invites.length) throw new Error('Invalid or expired invite code');
      const invite = invites[0] as { id: string; household_id: string };
      await sql`UPDATE users SET household_id = ${invite.household_id} WHERE id = ${userId}`;
      await sql`UPDATE household_invites SET used_at = NOW() WHERE id = ${invite.id}`;
      const hhRows = await sql`SELECT * FROM households WHERE id = ${invite.household_id} LIMIT 1`;
      return hhRows[0];
    },
    leave: async () => {
      const { userId } = await getAuthContext();
      await sql`UPDATE users SET household_id = NULL WHERE id = ${userId}`;
    },
  },
  shoppingTrips: {
    /**
     * La sección Compras: SOLO tickets de super.
     *
     * Una cena o una farmacia no tienen precio que comparar ni despensa que
     * llenar, y colarlas aquí ensuciaba el total, el promedio por ticket y las
     * medallas de "más cara / más barata". Viven en el Plan Financiero.
     */
    list: async () => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const rows = await sql`
        SELECT t.*, COALESCE(s.repartido, 0) AS split_total
        FROM shopping_trips t
        LEFT JOIN (
          SELECT trip_id, SUM(amount) AS repartido
            FROM shopping_trip_splits GROUP BY trip_id
        ) s ON s.trip_id = t.id
        WHERE t.user_id = ${userId} AND t.kind = 'grocery'
        ORDER BY t.date DESC
      `;
      return rows.map((row) => mapShoppingTrip(row as Record<string, unknown>));
    },
    /**
     * El último ticket de súper, con cuántos productos llevó.
     *
     * Para la cabecera del Modo Supermercado, que enseñaba «el súper con más
     * visitas y lo gastado en él desde siempre»: una estadística en la puerta
     * de la tienda. Lo que sirve al entrar es lo último que se compró, dónde y
     * por cuánto — y de un toque, el ticket.
     */
    latest: async (): Promise<{ trip: ShoppingTrip; items: number } | null> => {
      const { userId } = await getAuthContext();
      const rows = await sql`
        SELECT t.*,
          (SELECT COUNT(*) FROM product_purchases pp WHERE pp.trip_id = t.id) AS item_count
        FROM shopping_trips t
        WHERE t.user_id = ${userId} AND t.kind = 'grocery'
        ORDER BY t.date DESC, t.created_at DESC
        LIMIT 1
      `;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return { trip: mapShoppingTrip(row), items: asInteger(row.item_count) };
    },
    /** Cuántos tickets NO son de super este mes — para el enlace al plan. */
    otherKindsThisMonth: async (): Promise<{ count: number; total: number }> => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const rows = await sql`
        SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
        FROM trip_kind_amounts
        WHERE user_id = ${userId} AND kind <> 'grocery'
          AND date >= DATE_TRUNC('month', NOW())
      `;
      const row = rows[0] as { count: unknown; total: unknown } | undefined;
      return { count: asInteger(row?.count), total: asNumber(row?.total) };
    },
    byStore: async () => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      // Real visits without double counting: formal trips (authoritative
      // total_spent) plus loose trip-less purchases grouped into one session
      // per shared batch timestamp. Counting product_purchases rows directly
      // reports line items as visits and re-counts itemized trip contents.
      const rows = await sql`
        SELECT name AS "storeName", SUM(total) AS total, COUNT(*) AS count
        FROM (
          SELECT COALESCE(store_name, 'Sin tienda') AS name, amount AS total
          FROM trip_kind_amounts WHERE user_id = ${userId} AND kind = 'grocery'
          UNION ALL
          SELECT COALESCE(store_name, 'Sin tienda') AS name,
            SUM(COALESCE(total_price, unit_price * quantity, 0)) AS total
          FROM product_purchases
          WHERE user_id = ${userId} AND trip_id IS NULL
          GROUP BY COALESCE(store_name, 'Sin tienda'), purchased_at
        ) visits
        GROUP BY name
        ORDER BY count DESC
      `;
      return rows.map((row) => ({
        storeName: asText(row.storeName, 'Sin tienda'),
        total: asNumber(row.total),
        count: asInteger(row.count),
      }));
    },
    /** El detalle abre CUALQUIER ticket: es donde se reclasifica uno mal puesto. */
    get: async (id: string) => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const tripRows = await sql`SELECT * FROM shopping_trips WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
      if (!tripRows[0]) return null;

      const [itemRows, splitRows] = await Promise.all([
        sql`
          SELECT pp.*, p.name AS product_name
          FROM product_purchases pp
          LEFT JOIN products p ON p.id = pp.product_id
          WHERE pp.trip_id = ${id}
          ORDER BY pp.created_at ASC
        `,
        sql`SELECT id, kind, amount, note FROM shopping_trip_splits WHERE trip_id = ${id} ORDER BY created_at ASC`,
      ]);
      return {
        ...mapShoppingTrip(tripRows[0] as Record<string, unknown>),
        items: itemRows.map((row) => mapProductPurchase(row as Record<string, unknown>)),
        splits: splitRows.map((r) => ({
          id: String((r as Record<string, unknown>).id),
          kind: normalizeExpenseKind((r as Record<string, unknown>).kind),
          amount: asNumber((r as Record<string, unknown>).amount),
          note: ((r as Record<string, unknown>).note as string | null) ?? null,
        })),
      } satisfies ShoppingTripDetail;
    },
    create: async (data: CreateShoppingTripDto) => {
      const { userId, householdId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const id = randomUUID();
      const rows = await sql`
        INSERT INTO shopping_trips (id, store_id, store_name, date, total_spent, currency, notes, kind, user_id, household_id, created_at, updated_at)
        VALUES (${id}, ${data.storeId ?? null}, ${data.storeName ?? null}, ${data.purchasedAt ?? new Date().toISOString()}, ${data.totalAmount ?? 0}, ${data.currency ?? 'USD'}, ${data.notes ?? null}, ${normalizeExpenseKind(data.kind)}, ${userId}, ${householdId}, NOW(), NOW())
        RETURNING *
      `;
      return {
        trip: mapShoppingTrip(rows[0] as Record<string, unknown>),
        items: [],
      } satisfies CreateShoppingTripResponse;
    },
    update: async (id: string, data: Partial<CreateShoppingTripDto>) => {
      const rows = await sql`
        UPDATE shopping_trips SET store_name = COALESCE(${data.storeName ?? null}, store_name), total_spent = COALESCE(${data.totalAmount ?? null}, total_spent), notes = COALESCE(${data.notes ?? null}, notes), updated_at = NOW()
        WHERE id = ${id} RETURNING *
      `;
      return mapShoppingTrip(rows[0] as Record<string, unknown>);
    },
    delete: async (id: string) => {
      await sql`DELETE FROM shopping_trips WHERE id = ${id}`;
    },
    priceComparison: async () => {
      const { userId } = await getAuthContext();
      await ensureTripSplitsSchema();
      const rows = await sql`
        SELECT
          p.id AS product_id,
          p.name AS product_name,
          pp.store_name,
          pp.brand,
          MIN(pp.unit_price) AS min_price,
          MAX(pp.unit_price) AS max_price,
          AVG(pp.unit_price) AS avg_price,
          COUNT(*) AS purchase_count,
          MAX(pp.purchased_at) AS last_seen_at
        FROM product_purchases pp
        JOIN products p ON p.id = pp.product_id
        -- Comparar precios entre supermercados: un ítem de un ticket que se
        -- reclasificó a "comida fuera" no es un precio de super.
        LEFT JOIN shopping_trips t ON t.id = pp.trip_id
        WHERE pp.unit_price IS NOT NULL
          AND pp.store_name IS NOT NULL
          AND pp.user_id = ${userId}
          AND (pp.trip_id IS NULL OR t.kind = 'grocery')
        -- Se agrupa TAMBIÉN por marca: dos marcas del mismo parmesano en la
        -- misma tienda son dos precios distintos, y promediarlos escondía
        -- justo la comparación que el usuario quiere hacer.
        GROUP BY p.id, p.name, pp.store_name, pp.brand
        ORDER BY p.name ASC, min_price ASC
      `;
      return rows.map((row) => ({
        productId: String(row.product_id),
        productName: asText(row.product_name),
        storeName: asText(row.store_name),
        brand: (row.brand as string | null) ?? null,
        minPrice: asNumber(row.min_price),
        maxPrice: asNumber(row.max_price),
        avgPrice: asNumber(row.avg_price),
        purchaseCount: asInteger(row.purchase_count),
        lastSeenAt: asIsoString(row.last_seen_at),
      }));
    },
  },

  productAliases: {
    /**
     * Los nombres con los que el recibo llama a cada producto, tal y como los
     * fue enseñando el usuario al vincular líneas a mano.
     *
     * Solo salen `productId` y `aliasNorm` porque es lo único que necesita el
     * emparejador; el texto crudo del ticket se guarda igualmente en la tabla,
     * pero no hace falta cargarlo en cada pantalla de ticket nuevo.
     */
    list: async (): Promise<ProductAliasLookup[]> => {
      const { userId } = await getAuthContext();
      await ensureProductAliasSchema();
      const rows = await sql`
        SELECT product_id, alias_norm
          FROM product_aliases
         WHERE user_id = ${userId}
      `;
      return rows.map((row) => ({
        productId: String(row.product_id),
        aliasNorm: String(row.alias_norm),
      }));
    },
  },
};
