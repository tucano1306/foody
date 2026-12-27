'use client';

import Icono from '@/components/ui/Icono';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import dynamic from 'next/dynamic';
import { AnimatePresence, motion } from 'framer-motion';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShoppingCartIcon } from '@heroicons/react/24/solid';
import {
  CheckIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  MagnifyingGlassPlusIcon,
  PlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { parseMoney } from '@/lib/money-input';
import CategorySelect from '@/components/ui/CategorySelect';
import ModalLayer from '@/components/ui/ModalLayer';
import type { ShoppingListItem } from '@foody/types';
import { haptic } from '@/lib/haptic';
import { playSound } from '@/lib/sound';
import { burstFromElement, confettiRain } from '@/lib/fx';
import { useCelebration } from '@/components/ui/Celebration';
import { matchesWords, normalizeSearchText, searchWords } from '@/lib/text-search';
import { useToast } from '@/components/ui/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { CATEGORY_ORDER, categoryEmoji } from '@/lib/categories';
import { lockBodyScroll } from '@/lib/scroll-lock';
import { siguienteSinPrecio, type LineaRonda } from '@/lib/ronda-precios';
import TripBoard from './TripBoard';
import TiendaDelViaje from './TiendaDelViaje';
import ConTarjetaToggle from '@/components/ui/ConTarjetaToggle';
import { claveDeTienda, type Sucursal, type TiendaResumen } from '@/lib/tiendas';
import type { SeleccionTienda } from '@/lib/geo';

const PriceScannerModal = dynamic(() => import('./PriceScannerModal'), { ssr: false });
const PhotoLightbox = dynamic(() => import('@/components/ui/PhotoLightbox'), { ssr: false });

interface Props {
  readonly initialItems: ShoppingListItem[];
  readonly pastStoreNames?: readonly string[];
  /**
   * Las categorías de toda la despensa.
   *
   * El desplegable se armaba solo con las de los productos PENDIENTES, así que
   * al lado de Productos parecía que le faltaban la mitad. Se unen las dos: las
   * que tienen algo por comprar llevan su número, y las demás salen igual —
   * elegir una vacía enseña el estado vacío, que es una respuesta honesta.
   */
  readonly allCategories?: readonly string[];
  /**
   * Lo apartado hoy con «No estaba en el súper». Casa lo sigue contando como
   * faltante y aquí no sale hasta finalizar la compra; nombrarlo al pie es lo
   * que hace que esa diferencia se entienda en vez de parecer un error.
   */
  readonly initialApartados?: ReadonlyArray<{ readonly productId: string; readonly name: string }>;
  /** Tus tiendas y sus sucursales: el selector «¿A dónde vas?» y la llegada. */
  readonly tiendas?: readonly TiendaResumen[];
  readonly sucursales?: readonly Sucursal[];
}

type Filter = 'all' | 'urgent' | 'low';

/**
 * One priced batch of a product: a meat tray with its own sticker, a bag of
 * produce weighed at the scale, a large vs. small bottle of the same thing,
 * or N identical units. `qty` is how many units/lbs the batch has and `total`
 * what that batch costs altogether. A product can hold several entries (two
 * trays, or one olive oil grande + one pequeño, each with its own price);
 * `label` is an optional user note to tell the entries apart.
 */
interface PriceEntry {
  qty: number;
  /** Price PER UNIT (mode 'unit'). The line total is qty × total. */
  total: number | null;
  label?: string;
  /** 'unit' (default): qty units × price per unit. 'lb': qty pounds × price per
   * pound. Both modes multiply quantity by a per-unit price so the totals are
   * consistent (produce like tomatoes/onions/limes is sold both ways, so each
   * entry picks its own mode). */
  mode?: 'unit' | 'lb';
  /** Price per pound (mode 'lb'). */
  unitPrice?: number | null;
}

/** Effective money of one entry: quantity × per-unit price, regardless of mode. */
/** Desplazamiento a partir del cual el gesto cuenta como acción. */
const CART_SWIPE_THRESHOLD = 80;

function entryTotal(e: PriceEntry): number {
  if (e.mode === 'lb') {
    return e.unitPrice != null && e.qty > 0 ? Math.round(e.qty * e.unitPrice * 100) / 100 : 0;
  }
  return e.total != null && e.qty > 0 ? Math.round(e.qty * e.total * 100) / 100 : 0;
}

function entryHasPrice(e: PriceEntry): boolean {
  return e.mode === 'lb' ? e.unitPrice != null : e.total !== null;
}

interface PersistedState {
  entries: Record<string, PriceEntry[]>;
  cartTimes: Record<string, number>;
  storeName: string;
  /**
   * En qué sucursal (fila de `stores`), con el nombre que tenía al elegirla.
   * Si al cerrar se escribe otra tienda en el nombre, la sucursal deja de
   * valer y no se manda: el nombre escrito es lo último que dijo el dueño.
   */
  storeBranch: { id: string; nombre: string } | null;
  /** Quién puso la tienda: el dueño o la llegada. Ver `SeleccionTienda`. */
  storeOrigen: SeleccionTienda['origen'];
  totalAmount: string;
}

// localStorage (not sessionStorage): the in-progress shopping session must
// survive the phone locking, the PWA being killed, or an accidental close.
const STORAGE_KEY = 'foody-sky-session-v2';

function loadPersisted(): PersistedState {
  const empty: PersistedState = { entries: {}, cartTimes: {}, storeName: '', storeBranch: null, storeOrigen: 'elegida', totalAmount: '' };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      entries: parsed.entries ?? {},
      cartTimes: parsed.cartTimes ?? {},
      storeName: parsed.storeName ?? '',
      storeBranch:
        parsed.storeBranch && typeof parsed.storeBranch.id === 'string' && typeof parsed.storeBranch.nombre === 'string'
          ? { id: parsed.storeBranch.id, nombre: parsed.storeBranch.nombre }
          : null,
      storeOrigen: parsed.storeOrigen === 'llegada' ? 'llegada' : 'elegida',
      totalAmount: parsed.totalAmount ?? '',
    };
  } catch {
    return empty;
  }
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

/** Accent/case-insensitive haystack match: "vitáminas" finds "Vitaminas". */
function normalizeText(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Sold-by-weight heuristic from the product's unit (lb, libras, kg, oz…). */
function isWeightUnit(unit: string | null | undefined): boolean {
  if (!unit) return false;
  return /\b(lb|lbs|libra|libras|kg|kilo|kilos|oz|onza|onzas|gr|gramo|gramos)\b/i.test(unit);
}

function entriesQty(entries: PriceEntry[] | undefined, fallback: number): number {
  if (!entries || entries.length === 0) return fallback;
  const sum = entries.reduce((s, e) => s + (Number.isFinite(e.qty) ? e.qty : 0), 0);
  return sum > 0 ? sum : fallback;
}

function entriesTotal(entries: PriceEntry[] | undefined): number {
  if (!entries) return 0;
  return entries.reduce((s, e) => s + entryTotal(e), 0);
}

/**
 * Una línea del carrito: un producto ya agarrado, cuánto se lleva y cuánto
 * cuesta. `estimated` marca el importe que NO se tecleó en esta compra, sino
 * que sale del último precio conocido: se suma —enseñar $0.00 sería mentir
 * sobre lo que va a costar el carro— pero se dice que es una estimación.
 */
export interface CartLine {
  readonly item: ShoppingListItem;
  readonly qty: number;
  readonly lineTotal: number;
  readonly estimated: boolean;
}

export interface CartSummary {
  readonly lines: CartLine[];
  readonly total: number;
  /** Productos con precio puesto en ESTA compra (tecleado o escaneado). */
  readonly pricedCount: number;
  readonly estimatedCount: number;
}

/**
 * El carrito, línea a línea y sumado.
 *
 * Una sola función para el número gordo de arriba, la hoja del carrito y el
 * resumen de «Comprados»: el mismo bucle vivía copiado en tres sitios, y con
 * tocar uno los totales dejaban de cuadrar entre ellos.
 */
export function cartSummary(
  items: readonly ShoppingListItem[],
  entries: Record<string, PriceEntry[]>,
): CartSummary {
  const lines: CartLine[] = [];
  let total = 0;
  let pricedCount = 0;
  let estimatedCount = 0;

  for (const item of items) {
    const list = entries[item.product.id];
    const qty = entriesQty(list, Math.max(1, item.quantityNeeded));
    const typed = entriesTotal(list);
    let lineTotal = typed;
    let estimated = false;

    if (typed > 0) {
      pricedCount += 1;
    } else if (item.product.lastPurchasePrice != null) {
      lineTotal = item.product.lastPurchasePrice * qty;
      estimated = true;
      estimatedCount += 1;
    }

    total += lineTotal;
    lines.push({ item, qty, lineTotal, estimated });
  }

  return { lines, total, pricedCount, estimatedCount };
}

/**
 * La capa de una hoja o un modal, colgada del <body>.
 *
 * `main` es `relative z-10`, así que crea un contexto de apilamiento: TODO lo
 * que se pinte dentro —por alto que tenga el z-index— queda por debajo de la
 * barra de pestañas (z-40, hermana de `main`), que tapa justo la franja de
 * abajo, donde viven los botones de cada hoja. Colgándola del body vuelve a
 * competir de tú a tú con la barra.
 */
function SheetLayer({ children }: { readonly children: React.ReactNode }) {
  return (
    <ModalLayer>
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">{children}</div>
    </ModalLayer>
  );
}

function defaultEntries(item: ShoppingListItem): PriceEntry[] {
  return [{ qty: Math.max(1, item.quantityNeeded), total: null }];
}

function fmtQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : qty.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function sortCategories(cats: string[]): string[] {
  return [...cats].sort((a, b) => {
    if (a === 'Sin categoría') return 1;
    if (b === 'Sin categoría') return -1;
    const oa = CATEGORY_ORDER[a.toLowerCase()] ?? 50;
    const ob = CATEGORY_ORDER[b.toLowerCase()] ?? 50;
    return oa === ob ? a.localeCompare(b, 'es') : oa - ob;
  });
}

/**
 * «12 artículos · $48.20» — el dato del que uno se siente dueño al terminar.
 * Sin total escrito se dice solo lo que sí se sabe, en vez de inventar un cero.
 */
export function resumenDeCompra(articulos: number, total: string): string {
  const cuantos = `${articulos} ${articulos === 1 ? 'artículo' : 'artículos'}`;
  const importe = parseMoney(total) ?? Number.NaN;
  return Number.isFinite(importe) && importe > 0
    ? `${cuantos} · $${importe.toFixed(2)}`
    : cuantos;
}

const SIN_TIENDAS: readonly TiendaResumen[] = [];
const SIN_SUCURSALES: readonly Sucursal[] = [];

export default function SupermarketView({
  initialItems,
  pastStoreNames,
  allCategories = [],
  initialApartados = [],
  tiendas = SIN_TIENDAS,
  sucursales = SIN_SUCURSALES,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const { celebrate } = useCelebration();
  const [items, setItems] = useState(initialItems);
  const [apartados, setApartados] = useState(initialApartados);
  const [, startTransition] = useTransition();
  const [completing, setCompleting] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  // ─── Persisted shopping session (survives app close) ───────────────────────
  const [hydrated, setHydrated] = useState(false);
  const [entries, setEntries] = useState<Record<string, PriceEntry[]>>({});
  /**
   * Marca comprada esta vez, por producto.
   *
   * En la lista pone «Queso Parmesano», pero en el estante hay tres marcas. Va
   * aquí y no en el producto porque para la despensa sigue siendo UN artículo:
   * lo que cambia es la marca de esta compra y su precio. Ver product-brands.ts.
   */
  const [brands, setBrands] = useState<Record<string, string>>({});
  /** Marcas que ya compró de cada producto, para ofrecerlas de un toque. */
  const [knownBrands, setKnownBrands] = useState<Record<string, string[]>>({});
  const [cartTimes, setCartTimes] = useState<Record<string, number>>({});
  const [storeName, setStoreName] = useState('');
  const [storeBranch, setStoreBranch] = useState<PersistedState['storeBranch']>(null);
  const [storeOrigen, setStoreOrigen] = useState<PersistedState['storeOrigen']>('elegida');
  const [totalAmount, setTotalAmount] = useState('');
  /**
   * Pagado con tarjeta de crédito. No se guarda con la sesión del súper: se
   * decide en la caja, al confirmar, y empieza apagado en cada compra.
   */
  const [paidWithCredit, setPaidWithCredit] = useState(false);

  useEffect(() => {
    const persisted = loadPersisted();
    setEntries(persisted.entries);
    setCartTimes(persisted.cartTimes);
    setStoreName(persisted.storeName);
    setStoreBranch(persisted.storeBranch);
    setStoreOrigen(persisted.storeOrigen);
    setTotalAmount(persisted.totalAmount);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ entries, cartTimes, storeName, storeBranch, storeOrigen, totalAmount } satisfies PersistedState),
      );
    } catch { /* storage full/blocked — keep going, worst case state is in memory */ }
  }, [hydrated, entries, cartTimes, storeName, storeBranch, storeOrigen, totalAmount]);

  /**
   * La tienda de esta compra tal como la ven el chip y el cierre. La sucursal
   * solo cuenta si sigue siendo de la tienda escrita: cambiar el nombre en
   * «Finalizar compra» a otra tienda la deja fuera sin borrarla.
   */
  const nombreTienda = storeName.trim();
  const seleccionTienda = useMemo<SeleccionTienda | null>(() => {
    if (!nombreTienda) return null;
    const storeId =
      storeBranch && claveDeTienda(storeBranch.nombre) === claveDeTienda(nombreTienda) ? storeBranch.id : null;
    return { nombre: nombreTienda, storeId, origen: storeOrigen };
  }, [nombreTienda, storeBranch, storeOrigen]);

  function cambiarTienda(sel: SeleccionTienda | null) {
    setStoreName(sel?.nombre ?? '');
    setStoreBranch(sel?.storeId ? { id: sel.storeId, nombre: sel.nombre } : null);
    setStoreOrigen(sel?.origen ?? 'elegida');
  }

  function clearSession() {
    setEntries({});
    setCartTimes({});
    setStoreName('');
    setStoreBranch(null);
    setStoreOrigen('elegida');
    setTotalAmount('');
    setPaidWithCredit(false);
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  }

  // ─── Editor / lightbox / scanner targets ───────────────────────────────────
  const [editorItemId, setEditorItemId] = useState<string | null>(null);
  const [scanTarget, setScanTarget] = useState<{ productId: string; index: number } | null>(null);
  const [zoomItem, setZoomItem] = useState<{ src: string; alt: string; origin?: DOMRect } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ShoppingListItem | null>(null);
  /**
   * POR QUÉ se quita, que decide qué pasa en Casa.
   *
   * - `ya-no`: ya no lo quiere, o lo reemplazó por otra cosa. Sale de la lista
   *   Y de los faltantes de Casa.
   * - `hoy-no`: no estaba en el súper. Se aparta hasta finalizar la compra y
   *   sigue como faltante en Casa.
   *
   * Solo existía el segundo, con la etiqueta «No estaba en el súper», y el
   * usuario lo usaba para lo primero: quitó el Queso Fresco porque ya no lo
   * quería y Casa seguía pidiendo «reponer 6» donde él esperaba 5. Los dos casos
   * son reales —ALL lo quitó el mismo día y SÍ esperaba que siguiera contando—,
   * así que se pregunta en vez de adivinar.
   */
  const [removeMode, setRemoveMode] = useState<'ya-no' | 'hoy-no'>('ya-no');
  const [removing, setRemoving] = useState(false);
  const [showAddSheet, setShowAddSheet] = useState(false);
  const [showCartSheet, setShowCartSheet] = useState(false);

  // Lock body scroll while a sheet/modal is open (mobile bottom sheets)
  const anySheetOpen = showModal || editorItemId !== null || showAddSheet || showCartSheet;
  useEffect(() => {
    if (!anySheetOpen) return;
    return lockBodyScroll();
  }, [anySheetOpen]);

  // Los atajos de marca se piden una sola vez: es una lista de nombres
  // cortos y evita teclear «Kraft» en cada compra.
  useEffect(() => {
    let alive = true;
    fetch('/api/products/brands', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => { if (alive) setKnownBrands(data as Record<string, string[]>); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const { inCart, notInCart, urgent, low } = useMemo(() => {
    const inCart = items.filter((i) => i.isInCart);
    const notInCart = items.filter((i) => !i.isInCart);
    const urgent = notInCart.filter((i) => i.product.stockLevel === 'empty');
    const low = notInCart.filter((i) => i.product.stockLevel === 'half');
    return { inCart, notInCart, urgent, low };
  }, [items]);

  const progress = items.length === 0 ? 0 : (inCart.length / items.length) * 100;

  const progressRef = useRef<HTMLDivElement>(null);
  const prevProgressRef = useRef(0);
  useEffect(() => {
    if (items.length > 0 && progress === 100 && prevProgressRef.current < 100) {
      playSound('levelup');
      haptic([20, 40, 20]);
      burstFromElement(progressRef.current);
    }
    prevProgressRef.current = progress;
  }, [progress, items.length]);

  // ─── Totals ─────────────────────────────────────────────────────────────────
  // El carrito en orden de «lo último que agarraste va primero»: es como se
  // enseña abajo y como lo lee la hoja del carrito.
  const cartOrdered = useMemo(
    () => [...inCart].sort((a, b) => (cartTimes[b.product.id] ?? 0) - (cartTimes[a.product.id] ?? 0)),
    [inCart, cartTimes],
  );
  const cart = useMemo(() => cartSummary(cartOrdered, entries), [cartOrdered, entries]);
  const { total: runningTotal, pricedCount, estimatedCount } = cart;

  const hasEstimated = estimatedCount > 0;

  // ─── Ronda de precios ───────────────────────────────────────────────────────
  // Del chip «N sin precio» del tablero a la hoja del primero, y de ahí a los
  // siguientes con un toque. Un importe estimado no cuenta como precio: es el
  // de la última vez, no el de hoy.
  const lineasRonda = useMemo<LineaRonda[]>(
    () => cart.lines.map((l) => ({ id: l.item.id, conPrecio: l.lineTotal > 0 && !l.estimated })),
    [cart.lines],
  );
  const sinPrecio = lineasRonda.filter((l) => !l.conPrecio).length;
  const [enRonda, setEnRonda] = useState(false);
  const [saltados, setSaltados] = useState<ReadonlySet<string>>(new Set());

  function empezarRonda() {
    const { id } = siguienteSinPrecio(lineasRonda, null);
    if (!id) return;
    setSaltados(new Set());
    setEnRonda(true);
    setEditorItemId(id);
  }

  function cerrarEditor() {
    setEditorItemId(null);
    setEnRonda(false);
  }

  // Si el carrito se vacía con la hoja abierta —se devolvió lo último a «Por
  // comprar»— la hoja se cierra sola: ya no tiene nada que enseñar.
  useEffect(() => {
    if (inCart.length === 0) setShowCartSheet(false);
  }, [inCart.length]);

  // ─── Cart toggle ────────────────────────────────────────────────────────────
  function replaceItem(id: string, updated: ShoppingListItem) {
    setItems((prev) => prev.map((i) => (i.id === id ? updated : i)));
  }

  async function fetchToggle(id: string, original: ShoppingListItem) {
    const res = await fetch(
      `/api/proxy/shopping-list/${id}/toggle-cart`,
      { method: 'PATCH', credentials: 'include' },
    );
    if (res.ok) {
      const updated: ShoppingListItem = await res.json();
      replaceItem(id, updated);
    } else {
      replaceItem(id, original);
    }
  }

  function toggleItem(id: string, el?: Element | null) {
    haptic(12);
    const original = items.find((i) => i.id === id);
    if (!original) return;
    const pid = original.product.id;
    if (original.isInCart) {
      playSound('uncart');
      setCartTimes((prev) => {
        const next = { ...prev };
        delete next[pid];
        return next;
      });
    } else {
      playSound('cart');
      burstFromElement(el);
      // Recency stamp: the most recently grabbed product leads the "Comprados"
      // section so pricing it right after picking it up is one tap away.
      setCartTimes((prev) => ({ ...prev, [pid]: Date.now() }));
      setEntries((prev) => (prev[pid]?.length ? prev : { ...prev, [pid]: defaultEntries(original) }));
    }
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, isInCart: !i.isInCart } : i)));
    startTransition(() => { void fetchToggle(id, original); });
  }

  // ─── Quitar de la lista: «ya no lo necesito» o «no estaba en el súper» ────
  async function performRemove() {
    if (!removeTarget) return;
    const target = removeTarget;
    const modo = removeMode;
    setRemoving(true);
    setItems((prev) => prev.filter((i) => i.id !== target.id));
    try {
      // «Ya no lo necesito» es lo mismo que el «ya tengo» de Casa: el producto
      // pasa a lleno y pierde su fila. Por eso usa esa misma ruta y no otra
      // — una sola manera de dejar de pedir que se reponga algo.
      const res = modo === 'ya-no'
        ? await fetch(`/api/proxy/products/${target.product.id}/mark-ok`, {
            method: 'PATCH',
            credentials: 'include',
          })
        : await fetch(`/api/proxy/shopping-list/${target.id}`, {
            method: 'DELETE',
            credentials: 'include',
          });
      if (modo === 'ya-no' && res.ok) {
        toast.show(`"${target.product.name}" ya no está en tus faltantes`, 'success');
      } else if (modo === 'hoy-no' && (res.ok || res.status === 404)) {
        // Si falta en casa, el servidor lo aparta en vez de borrarlo: vuelve al
        // finalizar la compra. Se nombra al pie para que no parezca perdido.
        if (target.product.stockLevel !== 'full') {
          setApartados((prev) => (
            prev.some((a) => a.productId === target.product.id)
              ? prev
              : [...prev, { productId: target.product.id, name: target.product.name }]
          ));
        }
        toast.show(`"${target.product.name}" quitado de la lista`, 'success');
      } else {
        setItems((prev) => [...prev, target]);
        toast.show('No se pudo quitar. Intenta de nuevo.', 'error');
      }
    } catch {
      setItems((prev) => [...prev, target]);
      toast.show('Sin conexión. Intenta de nuevo.', 'error');
    } finally {
      setRemoving(false);
      setRemoveTarget(null);
      setEditorItemId((cur) => (cur === target.id ? null : cur));
    }
  }

  // ─── Add a product to today's list ──────────────────────────────────────────
  function handleAdded(newItem: ShoppingListItem) {
    setItems((prev) => (prev.some((i) => i.product.id === newItem.product.id) ? prev : [newItem, ...prev]));
    setApartados((prev) => prev.filter((a) => a.productId !== newItem.product.id));
    toast.show(`"${newItem.product.name}" agregado a la lista ✓`, 'success');
    // Gentle minor-ish tone: joining the shopping list means something ran out.
    playSound('low');
    haptic(12);
  }

  // ─── Price entries ──────────────────────────────────────────────────────────
  function getEntriesFor(item: ShoppingListItem): PriceEntry[] {
    const list = entries[item.product.id];
    return list && list.length > 0 ? list : defaultEntries(item);
  }

  function updateEntries(productId: string, updater: (prev: PriceEntry[]) => PriceEntry[], item: ShoppingListItem) {
    setEntries((prev) => {
      const current = prev[productId]?.length ? prev[productId] : defaultEntries(item);
      return { ...prev, [productId]: updater(current) };
    });
  }

  /** Abre el carrito por dentro: qué llevas ya y cuánto suma cada cosa. */
  function openCartSheet() {
    if (inCart.length === 0) return;
    haptic(10);
    setShowCartSheet(true);
  }

  // ─── Finalize ───────────────────────────────────────────────────────────────
  function openModal() {
    if (inCart.length === 0) return;
    if (!storeName && pastStoreNames && pastStoreNames.length > 0) {
      setStoreName(pastStoreNames[0]);
    }
    if (runningTotal > 0) {
      setTotalAmount(runningTotal.toFixed(2));
    }
    setShowModal(true);
    haptic(12);
  }

  async function confirmShopping() {
    if (inCart.length === 0) return;
    setCompleting(true);
    haptic([25, 50, 25]);

    // Collapse each product's entries into what the API stores: total quantity
    // bought and the effective unit price (mixed-price trays average out so
    // qty × unitPrice always equals what was really paid).
    const quantities: Record<string, number> = {};
    const unitPrices: Record<string, number> = {};
    for (const item of inCart) {
      const list = getEntriesFor(item);
      const qty = entriesQty(list, Math.max(1, item.quantityNeeded));
      const lineTotal = entriesTotal(list);
      quantities[item.product.id] = qty;
      if (lineTotal > 0 && qty > 0) {
        unitPrices[item.product.id] = lineTotal / qty;
      }
    }

    try {
      const res = await fetch('/api/shopping-list/complete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeName: storeName.trim() || undefined,
          // La sucursal solo si es de la tienda escrita; el servidor vuelve a
          // comprobar que es tuya y que el nombre cuadra.
          storeId: seleccionTienda?.storeId ?? undefined,
          totalAmount: parseMoney(totalAmount) ?? undefined,
          quantities,
          unitPrices: Object.keys(unitPrices).length > 0 ? unitPrices : undefined,
          // Solo las marcas de lo que va en el carrito, y solo las escritas:
          // mandar cadenas vacías crearía una «marca sin nombre» en la base.
          brands: Object.fromEntries(
            inCart
              .map((i) => [i.product.id, (brands[i.product.id] ?? '').trim()] as const)
              .filter(([, b]) => b.length > 0),
          ),
          paidWithCredit: paidWithCredit || undefined,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        playSound('purchase');
        confettiRain();
        // La compra terminada es el logro grande de esta pantalla: se dice con
        // el número que costó llenar el carrito, no con un aviso de esquina.
        //
        // SIN chispas propias: la lluvia de confeti ya está cayendo por encima
        // (va en su propia capa, más alta). Sumar los dos sistemas serían ~84
        // partículas a la vez —trabajo de sobra para un teléfono modesto— y
        // visualmente se estorban en vez de sumar.
        celebrate({
          emoji: '🛍️',
          title: '¡Compra hecha!',
          detail: resumenDeCompra(inCart.length, totalAmount),
        });
        if (data.purchaseError) {
          toast.show('Compra guardada, pero algunos precios no se pudieron guardar.', 'info');
        } else {
          toast.show('¡Compra registrada! Tu despensa se actualizó ✓', 'success');
        }
        setShowModal(false);
        clearSession();
        setItems((prev) => prev.filter((i) => !i.isInCart));
        // El servidor ya los devolvió a la lista; el refresco los trae.
        setApartados([]);
        router.refresh();
      } else {
        toast.show('No se pudo completar la compra. Intenta de nuevo.', 'error');
      }
    } catch {
      toast.show('Sin conexión. Verifica tu red e inténtalo de nuevo.', 'error');
    } finally {
      setCompleting(false);
    }
  }

  // ─── Search + filters (cover BOTH pending and purchased) ────────────────────
  // Por palabras y en un solo texto: antes el nombre y la categoría se miraban
  // por separado, así que «dental higiene» no encontraba nada aunque una
  // palabra estuviera en cada campo. Ver text-search.ts.
  //
  // La cadena normalizada se guarda aparte de las palabras porque es lo que
  // llevan las listas de dependencias de abajo: `searchWords` devuelve un
  // arreglo nuevo en cada render y usarlo ahí recalcularía todo sin parar.
  const q = normalizeSearchText(search);
  const searchTerms = q ? q.split(' ') : [];

  function matches(item: ShoppingListItem): boolean {
    if (searchTerms.length > 0) {
      const hay = `${item.product.name} ${item.product.category ?? 'Sin categoría'}`;
      if (!matchesWords(hay, searchTerms)) return false;
    }
    // Accent/case-insensitive: selecting "Lácteos" also matches products saved
    // as "lácteos", "Lacteos", "LÁCTEOS"… so no item of the category is hidden.
    if (categoryFilter && normalizeText(item.product.category ?? 'Sin categoría') !== normalizeText(categoryFilter)) return false;
    return true;
  }

  const visiblePending = useMemo(() => {
    const filtered = notInCart.filter((i) => {
      if (!matches(i)) return false;
      if (filter === 'urgent' && i.product.stockLevel !== 'empty') return false;
      if (filter === 'low' && i.product.stockLevel !== 'half') return false;
      return true;
    });
    // Urgent first inside the pending grid, then category order, then name.
    return [...filtered].sort((a, b) => {
      const ua = a.product.stockLevel === 'empty' ? 0 : 1;
      const ub = b.product.stockLevel === 'empty' ? 0 : 1;
      if (ua !== ub) return ua - ub;
      const ca = CATEGORY_ORDER[(a.product.category ?? '').toLowerCase()] ?? 50;
      const cb = CATEGORY_ORDER[(b.product.category ?? '').toLowerCase()] ?? 50;
      if (ca !== cb) return ca - cb;
      return a.product.name.localeCompare(b.product.name, 'es');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notInCart, q, filter, categoryFilter]);

  // Purchased: most recently grabbed first — the item just picked up is the
  // one whose price the user wants to type right now.
  const visiblePurchased = useMemo(() => {
    return cartOrdered.filter((i) => matches(i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartOrdered, q, categoryFilter]);

  // Total of only the currently-visible purchased items — so a category filter
  // shows the sum of what's on screen, not the whole cart. When no filter is
  // active this equals runningTotal (visiblePurchased === inCart).
  const { visiblePurchasedTotal, visibleHasEstimated } = useMemo(() => {
    const { total, estimatedCount: estimados } = cartSummary(visiblePurchased, entries);
    return { visiblePurchasedTotal: total, visibleHasEstimated: estimados > 0 };
  }, [visiblePurchased, entries]);

  const availableCategories = useMemo(() => {
    // Dedupe by normalized key so "Lácteos" and "lácteos" collapse into one
    // dropdown option (matches the accent/case-insensitive filter above).
    const seen = new Map<string, string>();
    for (const cat of [...items.map((i) => i.product.category?.trim() || 'Sin categoría'), ...allCategories]) {
      const limpio = cat.trim();
      if (!limpio) continue;
      const key = normalizeText(limpio);
      if (!seen.has(key)) seen.set(key, limpio);
    }
    return sortCategories([...seen.values()]);
  }, [items, allCategories]);

  /** Cuántos productos PENDIENTES hay en cada categoría, para el desplegable. */
  const categoryCounts = useMemo(() => {
    const n = new Map<string, number>();
    for (const i of items) {
      const cat = i.product.category?.trim() || 'Sin categoría';
      const real = availableCategories.find((c) => normalizeText(c) === normalizeText(cat)) ?? cat;
      n.set(real, (n.get(real) ?? 0) + 1);
    }
    return n;
  }, [items, availableCategories]);

  const searching = q.length > 0 || categoryFilter !== null || filter !== 'all';
  const editorItem = editorItemId ? items.find((i) => i.id === editorItemId) ?? null : null;

  // Solo en ronda y con algo detrás: si no queda ninguno, «Listo» basta.
  const proximo = enRonda && editorItem?.isInCart
    ? siguienteSinPrecio(lineasRonda, editorItem.id, saltados)
    : null;
  const siguienteEnRonda = proximo?.id && editorItem
    ? {
        restantes: proximo.restantes,
        onNext: () => {
          // El que se deja sin precio no vuelve a salir en esta ronda.
          if (!lineasRonda.find((l) => l.id === editorItem.id)?.conPrecio) {
            setSaltados((prev) => new Set(prev).add(editorItem.id));
          }
          haptic(8);
          setEditorItemId(proximo.id);
        },
      }
    : undefined;

  if (items.length === 0) {
    return (
      <div className="text-center py-20">
        <p className="text-6xl mb-4"><span className="inline-block animate-bounce"><Icono e="🎉" className="h-4 w-4" /></span></p>
        <h2 className="text-xl font-semibold text-slate-600 mb-2">¡Lista vacía!</h2>
        <p className="text-slate-400">No tienes productos marcados para comprar.</p>
        <button
          type="button"
          onClick={() => setShowAddSheet(true)}
          className="mt-5 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-bold transition active:scale-95 shadow-sm"
        >
          ＋ Agregar un producto a la lista
        </button>
        <p className="mt-3">
          <Link href="/home" className="text-brand-500 hover:underline text-sm">
            Volver a casa
          </Link>
        </p>
        {showAddSheet && (
          <AddProductSheet
            existingProductIds={new Set(items.map((i) => i.product.id))}
            onAdded={handleAdded}
            onClose={() => setShowAddSheet(false)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-32">
      {/* ─── Tablero: lo que llevas, lo que falta y lo que no tiene precio ─── */}
      <TripBoard
        ref={progressRef}
        enCarrito={inCart.length}
        totalLista={items.length}
        total={runningTotal}
        hayEstimados={hasEstimated}
        sinPrecio={sinPrecio}
        onAbrirCarrito={openCartSheet}
        onPonerPrecios={empezarRonda}
      />

      {/* ─── La tienda: puesta al empezar (o sola al llegar), no al cerrar ── */}
      <TiendaDelViaje tiendas={tiendas} sucursales={sucursales} seleccion={seleccionTienda} onCambiar={cambiarTienda} />

      {/* ─── Search + add + filters ──────────────────────────────────────────── */}
      <div className="space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--ink-subtle)] pointer-events-none"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar"
              aria-label="Buscar producto o categoría"
              /* 16 px de texto: por debajo, Safari en iOS hace zoom al enfocar
                 y descoloca la pantalla — justo con el móvil en la mano y de
                 pie en la tienda, que es como se usa esta sección. */
              className="w-full h-12 pl-11 pr-11 rounded-2xl border border-[var(--line)] bg-[var(--surface)] text-base text-[var(--ink)] placeholder:text-[var(--ink-subtle)] shadow-[var(--shadow-xs)] focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/25 transition"
            />
            {search && (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 grid place-items-center rounded-full text-[var(--ink-subtle)] touch-auto-size"
              >
                <XMarkIcon className="w-[18px] h-[18px]" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowAddSheet(true)}
            aria-label="Agregar un producto a la lista"
            className="btn-primary shrink-0 h-12 px-4 grid place-items-center rounded-2xl text-sm"
          >
            <PlusIcon className="w-5 h-5 sm:hidden" />
            <span className="hidden sm:inline">Agregar</span>
          </button>
        </div>

        <div className="scroll-row flex gap-2 overflow-x-auto -mx-1 px-1">
          {([
            { k: 'all', label: `Todos · ${notInCart.length}` },
            { k: 'urgent', label: `Se acabó · ${urgent.length}` },
            { k: 'low', label: `Bajo · ${low.length}` },
          ] as { k: Filter; label: string }[]).map(({ k, label }) => (
            <button
              key={k}
              onClick={() => setFilter(k)}
              aria-pressed={filter === k}
              className={`shrink-0 px-4 py-2 rounded-full text-sm font-semibold touch-auto-size ${
                filter === k
                  ? 'bg-brand-600 text-white shadow-[var(--shadow-xs)]'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-sky-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {availableCategories.length > 1 && (
          <CategorySelect
            categories={availableCategories}
            counts={categoryCounts}
            total={items.length}
            value={categoryFilter}
            onChange={setCategoryFilter}
          />
        )}
      </div>

      {/* ─── Search verdict: nothing pending, but maybe already bought ───────── */}
      {searching && visiblePending.length === 0 && visiblePurchased.length > 0 && (
        <div className="flex items-center gap-2.5 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 rounded-2xl px-4 py-3">
          <Icono e="✅" />
          <p className="text-sm text-sky-800 dark:text-sky-200 leading-snug">
            <strong>Ya está en tu carrito.</strong> Lo encontrarás abajo en «Comprados».
          </p>
        </div>
      )}
      {searching && visiblePending.length === 0 && visiblePurchased.length === 0 && (
        <div className="text-center py-8 px-4 bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
          <p className="mb-2"><Icono e="🔍" className="h-7 w-7" /></p>
          <p className="text-sm text-slate-500 dark:text-slate-400">No está en la lista de hoy</p>
          {search.trim() && (
            <motion.button
              type="button"
              onClick={() => setShowAddSheet(true)}
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              whileTap={{ scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 400, damping: 18 }}
              className="animate-glow mt-4 w-full flex flex-col items-center gap-1 px-5 py-4 rounded-2xl bg-linear-to-r from-sky-500 to-sky-600 hover:from-sky-600 hover:to-sky-700 text-white shadow-xl shadow-sky-500/40 transition"
            >
              <span className="flex items-center gap-2 text-base font-black">
                                Buscar «{search.trim()}» en tu despensa
              </span>
              <span className="text-xs font-semibold opacity-90">y agregarlo a la lista de hoy</span>
            </motion.button>
          )}
          <p className="mt-3">
            <button
              type="button"
              onClick={() => { setSearch(''); setFilter('all'); setCategoryFilter(null); }}
              className="px-4 py-1.5 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
            >
              Limpiar filtros
            </button>
          </p>
        </div>
      )}

      {/* ─── Por comprar (card grid, pantry-style) ───────────────────────────── */}
      {visiblePending.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300">
              Por comprar
            </h2>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">
              {visiblePending.length} {pluralize(visiblePending.length, 'producto', 'productos')}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {visiblePending.map((item) => (
              <ProductPurchaseCard
                key={item.id}
                item={item}
                inCart={false}
                lineTotal={entriesTotal(entries[item.product.id])}
                lineQty={entriesQty(entries[item.product.id], Math.max(1, item.quantityNeeded))}
                onOpen={() => setEditorItemId(item.id)}
                onZoom={(src, origin) => setZoomItem({ src, alt: item.product.name, origin })}
                onToggleCart={() => toggleItem(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {notInCart.length === 0 && inCart.length > 0 && !searching && (
        <div className="text-center py-8 bg-sky-50/60 dark:bg-sky-900/20 rounded-2xl border border-sky-200 dark:border-sky-800">
          <p className="text-3xl mb-2"><Icono e="🎉" className="h-8 w-8" /></p>
          <p className="text-sm font-semibold text-sky-700 dark:text-sky-300">¡Todo está en el carrito!</p>
        </div>
      )}

      {/* ─── Apartados hoy ─────────────────────────────────────────────────────
          Casa los sigue contando como faltantes y aquí no salen: sin esta línea,
          las dos pantallas parecían contar mal. */}
      {apartados.length > 0 && !searching && (
        <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400">
          No estaban en el súper:{' '}
          <span className="font-semibold text-slate-600 dark:text-slate-300">
            {apartados.map((a) => a.name).join(', ')}
          </span>
          . Vuelven a la lista al finalizar la compra.
        </p>
      )}

      {/* ─── Comprados (recency-ordered card grid) ───────────────────────────── */}
      {visiblePurchased.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300">
              Comprados
            </h2>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">
              {visiblePurchasedTotal > 0
                ? `${visiblePurchased.length} · ${visibleHasEstimated ? '≈' : ''}$${visiblePurchasedTotal.toFixed(2)}`
                : `${visiblePurchased.length} ${pluralize(visiblePurchased.length, 'producto', 'productos')}`}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {visiblePurchased.map((item) => (
              <ProductPurchaseCard
                key={item.id}
                item={item}
                inCart
                lineTotal={entriesTotal(entries[item.product.id])}
                lineQty={entriesQty(entries[item.product.id], Math.max(1, item.quantityNeeded))}
                onOpen={() => setEditorItemId(item.id)}
                onZoom={(src, origin) => setZoomItem({ src, alt: item.product.name, origin })}
                onToggleCart={() => toggleItem(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {/* ─── Floating complete button ────────────────────────────────────────── */}
      {/* Encima de la barra de pestañas, no debajo. `main` es `relative z-10` y
          crea contexto de apilamiento, así que por alto que fuera el z-index de
          aquí dentro, la barra (z-40, hermana de `main`) se pintaba ENCIMA: con
          el móvil en la mano, «Finalizar» salía detrás de «Casa · Súper ·
          Productos» y la compra no había manera de cerrarla. Se coloca como el
          FAB y los avisos, a la altura de la barra más un respiro; --tabbar-h
          ya incluye la muesca de gestos del iPhone. */}
      {inCart.length > 0 && (
        <div className="fixed inset-x-4 bottom-[calc(var(--tabbar-h)+0.75rem)] z-40 md:bottom-6 md:left-auto md:right-8 md:w-96">
          <motion.button
            onClick={openModal}
            disabled={completing}
            className={`btn-primary w-full py-4 rounded-2xl text-base font-bold disabled:opacity-50 flex items-center justify-center gap-2${notInCart.length === 0 ? ' animate-glow' : ''}`}
            whileTap={{ scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 400, damping: 18 }}
          >
            {completing ? (
              'Procesando...'
            ) : (
              <>
                <ShoppingCartIcon className="w-5 h-5" />
                {runningTotal > 0
                  ? `Finalizar · $${runningTotal.toFixed(2)} · ${inCart.length} ${pluralize(inCart.length, 'item', 'items')}`
                  : `Finalizar compra · ${inCart.length} ${pluralize(inCart.length, 'item', 'items')}`}
              </>
            )}
          </motion.button>
        </div>
      )}

      {/* ─── Cart sheet (qué llevas ya) ──────────────────────────────────────── */}
      {showCartSheet && (
        <CartSheet
          lines={cart.lines}
          total={runningTotal}
          pricedCount={pricedCount}
          estimatedCount={estimatedCount}
          onEdit={(id) => setEditorItemId(id)}
          onReturnToPending={(id) => toggleItem(id)}
          onFinish={() => { setShowCartSheet(false); openModal(); }}
          onClose={() => setShowCartSheet(false)}
        />
      )}

      {/* ─── Price editor bottom sheet ───────────────────────────────────────── */}
      {editorItem && (
        <PriceEditorSheet
          item={editorItem}
          entries={getEntriesFor(editorItem)}
          brand={brands[editorItem.product.id] ?? ''}
          brandOptions={knownBrands[editorItem.product.id] ?? []}
          onBrandChange={(b) =>
            setBrands((prev) => ({ ...prev, [editorItem.product.id]: b }))
          }
          onChange={(updater) => updateEntries(editorItem.product.id, updater, editorItem)}
          onScan={(index) => setScanTarget({ productId: editorItem.product.id, index })}
          onRemoveFromList={!editorItem.isInCart
            ? (modo) => { setRemoveMode(modo); setRemoveTarget(editorItem); }
            : undefined}
          onMarkBought={!editorItem.isInCart ? () => { toggleItem(editorItem.id); } : undefined}
          onReturnToPending={editorItem.isInCart ? () => { toggleItem(editorItem.id); } : undefined}
          onZoom={(src, origin) => setZoomItem({ src, alt: editorItem.product.name, origin })}
          siguiente={siguienteEnRonda}
          onClose={cerrarEditor}
        />
      )}

      {/* ─── Price scanner (fills one entry's total) ─────────────────────────── */}
      {scanTarget && (
        <PriceScannerModal
          productName={items.find((i) => i.product.id === scanTarget.productId)?.product.name ?? ''}
          onPrice={(price) => {
            const item = items.find((i) => i.product.id === scanTarget.productId);
            if (item) {
              updateEntries(scanTarget.productId, (prev) =>
                prev.map((e, idx) => {
                  if (idx !== scanTarget.index) return e;
                  // In lb mode the sticker price is per pound; in unit mode it's
                  // the price per unit (the line total is qty × this).
                  return e.mode === 'lb' ? { ...e, unitPrice: price } : { ...e, total: price };
                }),
              item);
            }
            setScanTarget(null);
            haptic(20);
          }}
          onClose={() => setScanTarget(null)}
        />
      )}

      {/* ─── Add-product sheet ───────────────────────────────────────────────── */}
      {showAddSheet && (
        <AddProductSheet
          existingProductIds={new Set(items.map((i) => i.product.id))}
          initialQuery={search.trim()}
          onAdded={handleAdded}
          onClose={() => setShowAddSheet(false)}
        />
      )}

      {/* ─── Photo zoom lightbox ─────────────────────────────────────────────── */}
      {zoomItem && (
        <PhotoLightbox
          src={zoomItem.src}
          alt={zoomItem.alt}
          originRect={zoomItem.origin}
          onClose={() => setZoomItem(null)}
        />
      )}

      {/* ─── Remove-from-list confirm ────────────────────────────────────────── */}
      <ConfirmDialog
        open={removeTarget !== null}
        title={removeMode === 'ya-no'
          ? `¿Ya no necesitas "${removeTarget?.product.name ?? ''}"?`
          : `¿"${removeTarget?.product.name ?? ''}" no estaba en el súper?`}
        message={removeMode === 'ya-no'
          ? 'Sale de la lista y de los faltantes de Casa. Sigue en Productos por si vuelves a comprarlo.'
          : 'Sale de la lista hasta que finalices la compra. En Casa sigue como faltante.'}
        confirmLabel={removeMode === 'ya-no' ? 'Ya no lo necesito' : 'Apartar por hoy'}
        destructive
        busy={removing}
        onConfirm={performRemove}
        onCancel={() => setRemoveTarget(null)}
      />

      {/* ─── Completion modal ────────────────────────────────────────────────── */}
      {showModal && (
        <SheetLayer>
          <button
            type="button"
            aria-label="Cerrar"
            className="absolute inset-0 bg-black/50 backdrop-blur-sm cursor-default"
            onClick={() => setShowModal(false)}
            onKeyDown={(e) => { if (e.key === 'Escape') setShowModal(false); }}
          />

          <div className="relative w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 max-h-[88dvh] flex flex-col">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Finalizar compra</h2>
              <button
                onClick={() => setShowModal(false)}
                className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 transition"
              >
                ✕
              </button>
            </div>

            <label
              htmlFor="modal-store-name"
              className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
            >
              ¿En qué supermercado compraste?
            </label>
            <input
              id="modal-store-name"
              list="store-suggestions"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              placeholder="Ej. Walmart, Soriana, HEB…"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-300 transition mb-4"
            />
            {pastStoreNames && pastStoreNames.length > 0 && (
              <datalist id="store-suggestions">
                {pastStoreNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}

            <label
              htmlFor="modal-total-amount"
              className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
            >
              ¿Cuánto gastaste en total?
            </label>
            <div className="relative mb-1.5">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-sm">$</span>
              <input
                id="modal-total-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                placeholder="0.00"
                className="w-full pl-7 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-300 transition"
              />
            </div>
            {runningTotal > 0 && (
              <div className="flex items-center justify-between bg-sky-50 border border-sky-200 rounded-xl px-3 py-2 mb-3 mt-2">
                <span className="text-sm text-sky-700 font-medium">
                  Suma de tus precios ({pricedCount}/{inCart.length})
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sky-700">${runningTotal.toFixed(2)}</span>
                  <button
                    type="button"
                    onClick={() => setTotalAmount(runningTotal.toFixed(2))}
                    className="text-xs px-2.5 py-0.5 rounded-full bg-sky-600 text-white font-semibold transition hover:bg-sky-700"
                  >
                    Usar
                  </button>
                </div>
              </div>
            )}

            <div className="mb-3">
              <ConTarjetaToggle value={paidWithCredit} onChange={setPaidWithCredit} />
            </div>

            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">
              Resumen
            </p>
            <div className="flex-1 overflow-y-auto space-y-2 mb-5 pr-1">
              {inCart.map((item) => {
                const list = getEntriesFor(item);
                const qty = entriesQty(list, Math.max(1, item.quantityNeeded));
                const lineTotal = entriesTotal(list);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setEditorItemId(item.id)}
                    className="w-full text-left bg-slate-50 dark:bg-slate-800 rounded-xl px-3 py-2.5 border border-slate-100 dark:border-slate-700 hover:border-sky-300 transition"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate min-w-0">
                        {item.product.name}
                      </span>
                      <span className={`text-xs font-bold shrink-0 ${lineTotal > 0 ? 'text-sky-700' : 'text-slate-400'}`}>
                        {lineTotal > 0 ? `$${lineTotal.toFixed(2)}` : 'sin precio'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {fmtQty(qty)} {item.product.unit || 'unid.'}
                      {list.filter(entryHasPrice).length > 1 && (
                        <> · {list
                          .filter(entryHasPrice)
                          .map((e, i) => {
                            const name = e.label?.trim() || `#${i + 1}`;
                            const money = entryTotal(e).toFixed(2);
                            return e.mode === 'lb' ? `${name} ${fmtQty(e.qty)} lb $${money}` : `${name} $${money}`;
                          })
                          .join(' · ')}</>
                      )}
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="flex gap-3 pb-[env(safe-area-inset-bottom)]">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="flex-1 py-3 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmShopping}
                disabled={completing}
                className="flex-1 py-3 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm transition disabled:opacity-50 active:scale-[0.98]"
              >
                {completing ? 'Guardando…' : '✓ Confirmar'}
              </button>
            </div>
          </div>
        </SheetLayer>
      )}
    </div>
  );
}

// ─── Card ─────────────────────────────────────────────────────────────────────

function ProductPurchaseCard({
  item,
  inCart,
  lineTotal,
  lineQty,
  onOpen,
  onZoom,
  onToggleCart,
}: {
  readonly item: ShoppingListItem;
  readonly inCart: boolean;
  readonly lineTotal: number;
  readonly lineQty: number;
  /** Tapping anywhere on the card opens the product's action sheet. */
  readonly onOpen: () => void;
  readonly onZoom: (src: string, origin?: DOMRect) => void;
  /** Deslizar hacia los lados mete o saca del carrito sin abrir nada. */
  readonly onToggleCart: () => void;
}) {
  const product = item.product;
  const urgent = !inCart && product.stockLevel === 'empty';
  const photoRef = useRef<HTMLButtonElement>(null);

  let borderCls = 'border-slate-100 dark:border-slate-800';
  if (inCart) borderCls = 'border-sky-300 ring-2 ring-sky-200/70 dark:border-sky-700 dark:ring-sky-900';
  else if (urgent) borderCls = 'border-blue-300 ring-1 ring-blue-200 dark:border-blue-800';

  return (
    /* En la tienda se compra con una mano: deslizar la tarjeta la mete o la
       saca del carrito, sin abrir la hoja de opciones. Debajo asoma la acción
       para que el gesto se descubra solo la primera vez. */
    <div className="relative rounded-2xl overflow-hidden">
      <div className="absolute inset-0 flex items-center justify-center bg-linear-to-r from-sky-200 to-blue-200" aria-hidden="true">
        <span className="text-xs font-black text-black text-center px-2">
          {inCart ? '↩︎ Sacar del carrito' : '✓ Al carrito'}
        </span>
      </div>
    <motion.div
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.5}
      onDragEnd={(_, info) => {
        if (Math.abs(info.offset.x) > CART_SWIPE_THRESHOLD) onToggleCart();
      }}
      className={`group relative bg-white dark:bg-slate-900 rounded-2xl border shadow-md transition-all duration-200 flex flex-col overflow-hidden touch-pan-y ${borderCls}`}
    >
      {/* Whole card = one tap target that opens the action sheet. Nothing
          happens by accident: buying, pricing and removing live in the sheet. */}
      <button
        ref={photoRef}
        type="button"
        aria-label={`Opciones de ${product.name}`}
        onClick={onOpen}
        className="w-full text-left focus:outline-none flex-1 flex flex-col"
      >
        <span className="relative aspect-4/3 bg-slate-50 dark:bg-slate-800 w-full overflow-hidden block">
          {product.photoUrl ? (
            <Image
              src={product.photoUrl}
              alt={product.name}
              fill
              className={`object-cover transition-all duration-300 ${inCart ? 'opacity-80' : ''}`}
              sizes="(max-width: 640px) 50vw, 25vw"
            />
          ) : (
            <span className="emoji-sobrio absolute inset-0 flex items-center justify-center text-4xl opacity-40 bg-linear-to-br from-sky-50 to-slate-100 dark:from-slate-800 dark:to-slate-900">
              {categoryEmoji(product.category)}
            </span>
          )}

          {/* Status badge */}
          {inCart ? (
            <span className="absolute top-2 right-2 w-7 h-7 rounded-full bg-sky-500 text-white flex items-center justify-center text-sm font-bold shadow">
              ✓
            </span>
          ) : (
            <span
              className={`absolute top-2 right-2 text-[11px] font-bold px-2 py-1 rounded-full bg-white/95 backdrop-blur-sm shadow-sm ${
 urgent ? 'text-blue-600' : 'text-sky-600'
 }`}
            >
              {urgent ? 'Urgente' : 'Bajo'}
            </span>
          )}

          {/* Line total captured so far */}
          {inCart && lineTotal > 0 && (
            <span className="absolute bottom-2 left-2 text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-600 text-white shadow tabular-nums">
              ${lineTotal.toFixed(2)}
            </span>
          )}
          {/* Y si aún no lo tiene, el hueco: un «$ ?» punteado en el mismo
              sitio. Dice que falta algo sin escribir cómo arreglarlo — la
              tarjeta entera ya abre la hoja del precio. */}
          {inCart && lineTotal <= 0 && (
            <span className="absolute bottom-2 left-2 text-[11px] font-bold px-2 py-0.5 rounded-full border border-dashed border-white/90 bg-black/35 text-white backdrop-blur-sm tabular-nums">
              $ ?
            </span>
          )}
        </span>

        {/* Info */}
        <span className="block p-2">
          <span className={`block font-semibold text-xs truncate ${inCart ? 'text-slate-400 line-through' : 'text-slate-800 dark:text-slate-100'}`}>
            {product.name}
          </span>
          {product.category && (
            <span className="block text-[11px] text-slate-400 mt-0.5 truncate">{product.category}</span>
          )}
          <span className="block text-[11px] text-slate-400 mt-0.5 tabular-nums">
            {fmtQty(lineQty)} {product.unit || 'unid.'}
            {!inCart && product.lastPurchasePrice != null && ` · últ. $${product.lastPurchasePrice.toFixed(2)}`}
          </span>
          {/*
            Antes esta pastilla decía «Toca para comprar / precio» y, ya en el
            carrito, «✓ Comprado · toca para opciones». Son instrucciones de uso
            impresas en el producto: la tarjeta ENTERA es el botón, así que
            explicar que se puede tocar sobra. Ahora la pastilla dice qué va a
            pasar —«Comprar»— o en qué estado está —«Comprado»—, que es lo que
            hace falta leer de reojo con el carro en la mano.
          */}
          <span className={`mt-1.5 mb-0.5 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold ${
            inCart
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'bg-brand-600 text-white'
          }`}>
            {inCart ? <CheckIcon className="w-4 h-4" /> : <ShoppingCartIcon className="w-4 h-4" />}
            {inCart ? 'Comprado' : 'Comprar'}
          </span>
        </span>
      </button>

      {/* Zoom — its own sibling tap target on top of the photo */}
      {product.photoUrl && (
        <button
          type="button"
          aria-label={`Ver foto de ${product.name}`}
          onClick={() => onZoom(product.photoUrl!, photoRef.current?.getBoundingClientRect())}
          className="absolute top-2 left-2 w-8 h-8 rounded-full bg-black/45 backdrop-blur-sm text-white grid place-items-center shadow focus:outline-none touch-auto-size"
        >
          <MagnifyingGlassPlusIcon className="w-[18px] h-[18px]" />
        </button>
      )}
    </motion.div>
    </div>
  );
}

// ─── Cart sheet ───────────────────────────────────────────────────────────────

/**
 * El carrito por dentro: lo que ya agarraste, cuánto llevas de cada cosa, lo
 * que va sumado y el botón de terminar.
 *
 * Se abre tocando el total. Antes, «¿qué llevo ya?» se contestaba bajando por
 * toda la rejilla hasta «Comprados» —con el carro en una mano y el móvil en la
 * otra— y el botón de finalizar quedaba aún más abajo. Aquí está todo en la
 * misma hoja, y cada línea abre su precio de un toque.
 */
function CartSheet({
  lines,
  total,
  pricedCount,
  estimatedCount,
  onEdit,
  onReturnToPending,
  onFinish,
  onClose,
}: {
  readonly lines: readonly CartLine[];
  readonly total: number;
  readonly pricedCount: number;
  readonly estimatedCount: number;
  readonly onEdit: (itemId: string) => void;
  readonly onReturnToPending: (itemId: string) => void;
  readonly onFinish: () => void;
  readonly onClose: () => void;
}) {
  const sinPrecio = lines.length - pricedCount;

  return (
    <SheetLayer>
      <button
        type="button"
        aria-label="Cerrar"
        className="absolute inset-0 bg-black/50 backdrop-blur-sm cursor-default"
        onClick={onClose}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Tu carrito"
        className="relative w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 max-h-[88dvh] flex flex-col"
      >
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Tu carrito</h2>
            <p className="text-[11px] text-slate-400">
              {lines.length} {pluralize(lines.length, 'producto', 'productos')}
              {sinPrecio > 0 && ` · ${sinPrecio} sin precio`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 transition shrink-0"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
          {lines.map(({ item, qty, lineTotal, estimated }) => (
            <div key={item.id} className="flex items-center gap-1.5">
              {/* Toda la línea abre el precio de ese producto: es lo único que
                  queda por hacer con algo que ya está en el carro. */}
              <button
                type="button"
                onClick={() => { haptic(8); onEdit(item.id); }}
                className="flex-1 min-w-0 flex items-center gap-3 p-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-sky-300 hover:bg-sky-50/40 dark:hover:bg-slate-800/60 transition text-left"
              >
                <span className="w-11 h-11 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 relative">
                  {item.product.photoUrl ? (
                    <Image src={item.product.photoUrl} alt="" fill className="object-cover" sizes="44px" />
                  ) : (
                    <span className="emoji-sobrio absolute inset-0 flex items-center justify-center text-lg opacity-50">
                      {categoryEmoji(item.product.category)}
                    </span>
                  )}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {item.product.name}
                  </span>
                  <span className="block text-[11px] text-slate-400 tabular-nums">
                    {fmtQty(qty)} {item.product.unit || 'unid.'}
                  </span>
                </span>
                {lineTotal > 0 ? (
                  <span
                    className={`shrink-0 text-sm font-bold tabular-nums ${
                      estimated ? 'text-slate-400' : 'text-sky-700 dark:text-sky-300'
                    }`}
                  >
                    {estimated ? '≈' : ''}${lineTotal.toFixed(2)}
                  </span>
                ) : (
                  <span className="shrink-0 text-base" aria-label="Sin precio"><Icono e="💵" className="h-4 w-4" /></span>
                )}
              </button>
              <button
                type="button"
                onClick={() => onReturnToPending(item.id)}
                aria-label={`Sacar ${item.product.name} del carrito`}
                className="w-9 h-9 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 transition active:scale-95 text-sm"
              >
                ↩
              </button>
            </div>
          ))}
        </div>

        <div
          className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800"
          style={{ paddingBottom: 'var(--safe-b)' }}
        >
          <div className="flex items-baseline justify-between mb-3">
            <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">
              {estimatedCount > 0 ? 'Estimado' : 'Total'}
            </span>
            <span className="text-2xl font-black text-sky-700 dark:text-sky-300 tabular-nums">
              {estimatedCount > 0 ? '≈' : ''}${total.toFixed(2)}
            </span>
          </div>
          <button
            type="button"
            onClick={onFinish}
            className="w-full py-3.5 rounded-2xl bg-linear-to-r from-sky-500 to-sky-700 hover:from-sky-600 hover:to-sky-800 text-white font-bold text-base transition active:scale-[0.98] shadow-lg shadow-sky-500/25 flex items-center justify-center gap-2"
          >
            <ShoppingCartIcon className="w-5 h-5" />
            Finalizar compra
          </button>
        </div>
      </div>
    </SheetLayer>
  );
}

// ─── Price editor bottom sheet ────────────────────────────────────────────────

function PriceEditorSheet({
  item,
  entries,
  onChange,
  onScan,
  brand,
  brandOptions,
  onBrandChange,
  onRemoveFromList,
  onMarkBought,
  onReturnToPending,
  onZoom,
  siguiente,
  onClose,
}: {
  readonly item: ShoppingListItem;
  readonly entries: PriceEntry[];
  readonly brand: string;
  readonly brandOptions: readonly string[];
  readonly onBrandChange: (brand: string) => void;
  readonly onChange: (updater: (prev: PriceEntry[]) => PriceEntry[]) => void;
  readonly onScan: (index: number) => void;
  readonly onRemoveFromList?: (modo: 'ya-no' | 'hoy-no') => void;
  readonly onMarkBought?: () => void;
  readonly onReturnToPending?: () => void;
  readonly onZoom: (src: string, origin?: DOMRect) => void;
  /** Ronda de precios: salta al próximo producto del carro sin precio. */
  readonly siguiente?: { readonly restantes: number; readonly onNext: () => void };
  readonly onClose: () => void;
}) {
  const sheetPhotoRef = useRef<HTMLButtonElement>(null);
  const product = item.product;
  const byWeight = isWeightUnit(product.unit);
  const unitLabel = product.unit || 'unid.';
  const totalQty = entriesQty(entries, 0);
  const lineTotal = entriesTotal(entries);
  const qtyStep = byWeight ? 0.25 : 1;

  function setEntry(index: number, patch: Partial<PriceEntry>) {
    onChange((prev) => prev.map((e, i) => (i === index ? { ...e, ...patch } : e)));
  }

  function addEntry() {
    haptic(8);
    onChange((prev) => [...prev, { qty: byWeight ? 1 : 1, total: null }]);
  }

  function removeEntry(index: number) {
    haptic(8);
    onChange((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  return (
    <SheetLayer>
      <button
        type="button"
        aria-label="Cerrar"
        className="absolute inset-0 bg-black/50 backdrop-blur-sm cursor-default"
        onClick={onClose}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      />

      <div className="relative w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 max-h-[88dvh] flex flex-col">
        {/* Header */}
        <div className="flex items-center gap-3 mb-4">
          <button
            ref={sheetPhotoRef}
            type="button"
            aria-label={product.photoUrl ? `Ver foto de ${product.name}` : undefined}
            disabled={!product.photoUrl}
            onClick={() => product.photoUrl && onZoom(product.photoUrl, sheetPhotoRef.current?.getBoundingClientRect())}
            className="w-14 h-14 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 relative focus:outline-none active:scale-95 transition"
          >
            {product.photoUrl ? (
              <>
                <Image src={product.photoUrl} alt={product.name} fill className="object-cover" sizes="56px" />
                <span className="absolute bottom-0.5 right-0.5 w-4 h-4 rounded-full bg-black/45 text-white text-[11px] flex items-center justify-center"><Icono e="🔍" className="h-4 w-4" /></span>
              </>
            ) : (
              <span className="emoji-sobrio absolute inset-0 flex items-center justify-center text-xl">
                {categoryEmoji(product.category)}
              </span>
            )}
          </button>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 truncate">{product.name}</h2>
            <p className="text-[11px] text-slate-400">
              {byWeight ? `Se vende por peso (${unitLabel})` : `Se vende por ${unitLabel}`}
              {product.lastPurchasePrice != null && ` · última vez $${product.lastPurchasePrice.toFixed(2)}`}
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 transition shrink-0"
          >
            ✕
          </button>
        </div>

        {/* ── Marca de ESTA compra ─────────────────────────────────────────
            En la lista pone «Queso Parmesano»; en el estante hay tres marcas y
            a veces te llevas otra. Anotarla aquí deja el artículo de despensa
            como está —sigue siendo uno— y etiqueta el precio, para que
            «Comparar precios» pueda decirte qué marca sale mejor en vez de
            promediarlas a ciegas. Opcional: en blanco no pasa nada. */}
        <div className="mb-3">
          <label className="block">
            <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-slate-400">
              Marca <span className="font-normal text-slate-400">· opcional</span>
            </span>
            <input
              type="text"
              value={brand}
              onChange={(e) => onBrandChange(e.target.value)}
              placeholder="¿Cuál te llevaste?"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-sm text-slate-800 dark:text-slate-100 focus:border-brand-500 focus:outline-none"
            />
          </label>
          {brandOptions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {brandOptions.map((b) => {
                const active = brand.trim().toLowerCase() === b.toLowerCase();
                return (
                  <button
                    key={b}
                    type="button"
                    onClick={() => { haptic(); onBrandChange(active ? '' : b); }}
                    aria-pressed={active}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition active:scale-95 ${
                      active
                        ? 'border-sky-500 bg-sky-500 text-white'
                        : 'border-sky-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {b}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Aquí había un párrafo de ayuda (💡 «Cada línea es un empaque con su
            precio…») encima de los campos, en cada producto y en cada compra.
            Lo que explicaba ya lo dice el botón de abajo, «＋ Agregar otro
            empaque con distinto precio»: se lee en el momento en que hace
            falta, no antes de empezar. */}

        {/* Entries */}
        <div className="flex-1 overflow-y-auto space-y-2 mb-3 pr-1">
          {entries.map((entry, index) => (
            // eslint-disable-next-line react/no-array-index-key
            <div key={index} className="bg-slate-50 dark:bg-slate-800 rounded-xl px-3 py-2.5 border border-slate-100 dark:border-slate-700">
              <div className="flex items-center justify-between mb-2 gap-2">
                {entries.length > 1 ? (
                  <input
                    type="text"
                    aria-label={`Nota del empaque ${index + 1}`}
                    value={entry.label ?? ''}
                    placeholder={`${byWeight ? 'Paquete' : 'Empaque'} ${index + 1} · nota (ej. grande)`}
                    maxLength={30}
                    onChange={(e) => setEntry(index, { label: e.target.value })}
                    className="flex-1 min-w-0 text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-transparent border-b border-dashed border-slate-200 dark:border-slate-700 focus:outline-none focus:border-sky-400 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 pb-0.5"
                  />
                ) : (
                  <span className="text-[11px] font-bold text-slate-400">
                    Cantidad y precio
                  </span>
                )}
                {entries.length > 1 && (
                  <button
                    type="button"
                    aria-label="Quitar esta línea"
                    onClick={() => removeEntry(index)}
                    className="text-[11px] text-slate-400 hover:text-blue-500 transition font-semibold"
                  >
                    ✕ quitar
                  </button>
                )}
              </div>
              {(() => {
                const mode: 'unit' | 'lb' = entry.mode ?? (byWeight ? 'lb' : 'unit');
                const step = mode === 'lb' ? 0.25 : 1;
                const qtyLabel = mode === 'lb' ? 'lb' : unitLabel;
                const computed = entryTotal(entry);
                return (
                  <>
                    {/* Mode toggle: sold by unit or by the pound */}
                    <div className="flex gap-1.5 mb-2">
                      <button
                        type="button"
                        aria-pressed={mode === 'unit'}
                        onClick={() => setEntry(index, { mode: 'unit' })}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition active:scale-95 ${
                          mode === 'unit'
                            ? 'bg-sky-600 text-white shadow-sm'
                            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        Por unidad
                      </button>
                      <button
                        type="button"
                        aria-pressed={mode === 'lb'}
                        onClick={() => setEntry(index, { mode: 'lb' })}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition active:scale-95 ${
                          mode === 'lb'
                            ? 'bg-sky-600 text-white shadow-sm'
                            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        Por libra
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Quantity (units or pounds) */}
                      <div className="flex items-center gap-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-0.5">
                        <button
                          type="button"
                          aria-label="Menos"
                          onClick={() => setEntry(index, { qty: Math.max(step, Math.round((entry.qty - step) * 100) / 100) })}
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-90 transition text-lg font-bold"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step="any"
                          aria-label={`Cantidad (${qtyLabel})`}
                          value={entry.qty === 0 ? '' : entry.qty}
                          placeholder="0"
                          onChange={(e) => {
                            const n = e.target.value === '' ? 0 : Number(e.target.value);
                            if (Number.isFinite(n) && n >= 0) setEntry(index, { qty: n });
                          }}
                          className="w-12 text-center text-sm font-bold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none tabular-nums"
                        />
                        <button
                          type="button"
                          aria-label="Más"
                          onClick={() => setEntry(index, { qty: Math.round((entry.qty + step) * 100) / 100 })}
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-90 transition text-lg font-bold"
                        >
                          ＋
                        </button>
                        <span className="text-[11px] text-slate-400 pr-1.5">{qtyLabel}</span>
                      </div>

                      {/* Price per unit (unit) or price per pound (lb) — both × qty */}
                      <div className="relative flex-1 min-w-0">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-sm">$</span>
                        {mode === 'lb' ? (
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="0.01"
                            aria-label="Precio por libra"
                            value={entry.unitPrice ?? ''}
                            placeholder="precio/lb"
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') { setEntry(index, { unitPrice: null }); return; }
                              const n = Number(raw);
                              if (Number.isFinite(n) && n >= 0) setEntry(index, { unitPrice: n });
                            }}
                            className="w-full pl-6 pr-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-800 dark:text-slate-100 tabular-nums focus:outline-none focus:ring-2 focus:ring-sky-300 transition"
                          />
                        ) : (
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="0.01"
                            aria-label={`Precio por ${unitLabel}`}
                            value={entry.total ?? ''}
                            placeholder="precio c/u"
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') { setEntry(index, { total: null }); return; }
                              const n = Number(raw);
                              if (Number.isFinite(n) && n >= 0) setEntry(index, { total: n });
                            }}
                            className="w-full pl-6 pr-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-800 dark:text-slate-100 tabular-nums focus:outline-none focus:ring-2 focus:ring-sky-300 transition"
                          />
                        )}
                      </div>

                      {/* Scan */}
                      <button
                        type="button"
                        aria-label="Escanear precio con la cámara"
                        onClick={() => onScan(index)}
                        className="w-9 h-9 shrink-0 flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-sky-300 transition active:scale-95 text-base"
                      >
                        <Icono e="📷" />
                      </button>
                    </div>

                    {/* La cuenta, cuando hay con qué hacerla. Con los campos
                        vacíos decía «Pon la cantidad y el precio… — la app
                        calcula el total»: una instrucción para dos casillas que
                        ya dicen qué llevan. Ahora aparece al teclear, y verla
                        multiplicar es lo que enseña que la app hace la cuenta. */}
                    {mode === 'lb' && entry.unitPrice != null && entry.qty > 0 && (
                      <p className="mt-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 tabular-nums">
                        {`${fmtQty(entry.qty)} lb × $${entry.unitPrice.toFixed(2)}/lb = $${computed.toFixed(2)}`}
                      </p>
                    )}
                    {mode === 'unit' && entry.total != null && entry.qty > 0 && (
                      <p className="mt-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 tabular-nums">
                        {`${fmtQty(entry.qty)} ${qtyLabel} × $${entry.total.toFixed(2)} = $${computed.toFixed(2)}`}
                      </p>
                    )}
                  </>
                );
              })()}
            </div>
          ))}

          <button
            type="button"
            onClick={addEntry}
            className="w-full py-2.5 rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs font-bold hover:border-sky-300 hover:text-sky-600 transition active:scale-[0.99]"
          >
            ＋ Agregar otro {byWeight ? 'paquete pesado' : 'empaque con distinto precio'}
          </button>
        </div>

        {/* Running line summary */}
        <div className="flex items-center justify-between bg-sky-50 dark:bg-sky-900/20 border border-sky-200 dark:border-sky-800 rounded-xl px-3 py-2 mb-3">
          <span className="text-sm text-sky-700 dark:text-sky-300 font-medium">
            {fmtQty(totalQty)} {unitLabel} en total
          </span>
          <span className="font-bold text-sky-700 dark:text-sky-300 tabular-nums">
            {lineTotal > 0 ? `$${lineTotal.toFixed(2)}` : 'sin precio'}
          </span>
        </div>

        {/* Actions */}
        <div className="space-y-2 pb-[env(safe-area-inset-bottom)]">
          {siguiente && (
            <button
              type="button"
              onClick={siguiente.onNext}
              className="btn-primary w-full py-3.5 rounded-2xl text-sm font-bold flex items-center justify-center gap-2"
            >
              Siguiente sin precio
              <span className="t-num rounded-full bg-white/20 px-2 py-0.5 text-xs">{siguiente.restantes}</span>
              <ChevronRightIcon aria-hidden="true" className="w-4 h-4" />
            </button>
          )}
          {onMarkBought && (
            <button
              type="button"
              onClick={() => { onMarkBought(); onClose(); }}
              className="w-full py-3 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm transition active:scale-[0.98]"
            >
              Marcar como comprado
            </button>
          )}
          {onReturnToPending && (
            <button
              type="button"
              onClick={() => { onReturnToPending(); onClose(); }}
              className="w-full py-3 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition active:scale-[0.98]"
            >
              ↩ Devolver a «Por comprar»
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition"
          >
            ✓ Listo
          </button>
          {/* Dos salidas porque son dos cosas distintas, y la de Casa depende de
              cuál: «ya no lo necesito» lo saca también de los faltantes; «no
              estaba en el súper» solo lo aparta de la lista de hoy. */}
          {onRemoveFromList && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onRemoveFromList('ya-no')}
                className="py-2.5 rounded-2xl text-blue-600 font-semibold text-xs hover:bg-blue-50 dark:hover:bg-blue-950/30 transition"
              >
                ✕ Ya no lo necesito
              </button>
              <button
                type="button"
                onClick={() => onRemoveFromList('hoy-no')}
                className="py-2.5 rounded-2xl text-slate-500 font-semibold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 transition"
              >
                No estaba en el súper
              </button>
            </div>
          )}
        </div>
      </div>
    </SheetLayer>
  );
}

// ─── Add-product bottom sheet ─────────────────────────────────────────────────

interface PantryPick {
  readonly id: string;
  readonly name: string;
  readonly photoUrl: string | null;
  readonly category: string | null;
  readonly stockLevel: 'full' | 'half' | 'empty';
  readonly unit: string;
  readonly lastPurchasePrice: number | null;
}

/**
 * Lets the user pull any pantry product into today's shopping list without
 * leaving the store — e.g. something removed by mistake, or an extra item
 * they decided to buy on the spot.
 */
function AddProductSheet({
  existingProductIds,
  initialQuery,
  onAdded,
  onClose,
}: {
  readonly existingProductIds: ReadonlySet<string>;
  readonly initialQuery?: string;
  readonly onAdded: (item: ShoppingListItem) => void;
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [products, setProducts] = useState<PantryPick[]>([]);
  const [query, setQuery] = useState(initialQuery ?? '');
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/proxy/products', { credentials: 'include', cache: 'no-store' });
        if (!res.ok) throw new Error('fetch failed');
        const rows = (await res.json()) as Record<string, unknown>[];
        if (cancelled) return;
        setProducts(rows.map((r) => ({
          id: String(r.id),
          name: String(r.name ?? ''),
          photoUrl: (r.photo_url as string | null) ?? null,
          category: (r.category as string | null) ?? null,
          stockLevel: (r.stock_level as 'full' | 'half' | 'empty') ?? 'full',
          unit: String(r.unit ?? ''),
          lastPurchasePrice: r.last_purchase_price == null ? null : Number(r.last_purchase_price),
        })));
      } catch {
        if (!cancelled) toast.show('No se pudieron cargar tus productos.', 'error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = useMemo(() => {
    const words = searchWords(query);
    const pool = products.filter((p) => !existingProductIds.has(p.id));
    const filtered =
      words.length > 0
        ? pool.filter((p) => matchesWords(`${p.name} ${p.category ?? ''}`, words))
        : pool;
    // Faltantes primero (lo más probable que quieras re-agregar), luego A-Z.
    return [...filtered].sort((a, b) => {
      const rank = (lvl: PantryPick['stockLevel']) => (lvl === 'empty' ? 0 : lvl === 'half' ? 1 : 2);
      const ra = rank(a.stockLevel);
      const rb = rank(b.stockLevel);
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, 'es');
    });
  }, [products, query, existingProductIds]);

  async function addProduct(p: PantryPick) {
    if (addingId) return;
    setAddingId(p.id);
    try {
      const res = await fetch('/api/proxy/shopping-list', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: p.id }),
      });
      if (!res.ok) throw new Error('add failed');
      const row = (await res.json()) as Record<string, unknown>;
      const now = new Date().toISOString();
      onAdded({
        id: String(row.id),
        productId: p.id,
        quantityNeeded: 1,
        isInCart: false,
        isPurchased: false,
        userId: '',
        createdAt: now,
        updatedAt: now,
        product: {
          id: p.id,
          name: p.name,
          description: null,
          photoUrl: p.photoUrl,
          category: p.category,
          currentQuantity: 0,
          minQuantity: 0,
          unit: p.unit,
          // Adding to the list marks the product as needed server-side, so a
          // fully-stocked pick shows as "half" locally to match.
          stockLevel: p.stockLevel === 'full' ? 'half' : p.stockLevel,
          isRunningLow: true,
          needsShopping: true,
          status: 'low',
          userId: '',
          isPrivate: false,
          createdAt: now,
          updatedAt: now,
          lastPurchasePrice: p.lastPurchasePrice,
          lastPurchaseDate: null,
          avgPrice: null,
          totalSpent: 0,
          totalPurchasedQty: 0,
          currency: 'USD',
        },
      });
      onClose();
    } catch {
      toast.show('No se pudo agregar. Intenta de nuevo.', 'error');
    } finally {
      setAddingId(null);
    }
  }

  function stockBadge(level: PantryPick['stockLevel']) {
    if (level === 'empty') return <span className="text-[11px] font-bold text-blue-600 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded-full shrink-0">Se acabó</span>;
    if (level === 'half') return <span className="text-[11px] font-bold text-sky-600 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded-full shrink-0">Bajo</span>;
    return <span className="text-[11px] font-bold text-sky-600 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded-full shrink-0">Tengo</span>;
  }

  return (
    <SheetLayer>
      <button
        type="button"
        aria-label="Cerrar"
        className="absolute inset-0 bg-black/50 backdrop-blur-sm cursor-default"
        onClick={onClose}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      />

      <div className="relative w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 h-[80dvh] flex flex-col">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Agregar a la lista</h2>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 transition"
          >
            ✕
          </button>
        </div>

        <div className="relative mb-3">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--ink-subtle)] pointer-events-none"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Busca en tu despensa…"
            aria-label="Buscar en tu despensa"
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-300 transition"
          />
        </div>

        <div className="flex-1 overflow-y-auto space-y-1.5 pb-[env(safe-area-inset-bottom)]">
          {loading && (
            <p className="text-center text-sm text-slate-400 py-10">Cargando tu despensa…</p>
          )}
          {!loading && visible.length === 0 && (
            <p className="text-center text-sm text-slate-400 py-10">
              {query ? 'Nada coincide con tu búsqueda.' : 'Todos tus productos ya están en la lista.'}
            </p>
          )}
          {visible.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={addingId !== null}
              onClick={() => addProduct(p)}
              className="w-full flex items-center gap-3 p-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-sky-300 hover:bg-sky-50/40 dark:hover:bg-slate-800/60 transition text-left disabled:opacity-60"
            >
              <span className="w-11 h-11 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 relative">
                {p.photoUrl ? (
                  <Image src={p.photoUrl} alt={p.name} fill className="object-cover" sizes="44px" />
                ) : (
                  <span className="emoji-sobrio absolute inset-0 flex items-center justify-center text-lg opacity-50">
                    {categoryEmoji(p.category)}
                  </span>
                )}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{p.name}</span>
                {p.category && (
                  <span className="block text-[11px] text-slate-400 truncate">{p.category}</span>
                )}
              </span>
              {stockBadge(p.stockLevel)}
              <span className="shrink-0 w-8 h-8 rounded-full bg-sky-600 text-white flex items-center justify-center text-sm font-bold shadow-sm">
                {addingId === p.id ? '…' : '＋'}
              </span>
            </button>
          ))}
        </div>
      </div>
    </SheetLayer>
  );
}
