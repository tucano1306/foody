'use client';

import Icono from '@/components/ui/Icono';
import { useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import type { Product, CreateProductDto } from '@foody/types';
import { isHeicFile, withTimeout, convertHeicToJpegBlob, dataUrlToBlob } from '@/lib/image-file';
import { categoryEmoji } from '@/lib/categories';
import { haptic } from '@/lib/haptic';
import { playSound } from '@/lib/sound';
import { useCelebration } from '@/components/ui/Celebration';
import { fitWithin, hasLiveCamera, PRODUCT_PHOTO_MAX, PRODUCT_PHOTO_QUALITY } from '@/lib/photo-capture';

// Solo se descarga al tocar «Cámara»: el formulario no la necesita para pintarse.
const ProductCamera = dynamic(() => import('./ProductCamera'), { ssr: false });

const MAX_IMAGE_FILE_SIZE = 15 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = 'JPG, PNG, WEBP, GIF, HEIC, HEIF';
const MAX_OUTPUT_DIMENSION = PRODUCT_PHOTO_MAX;
const COMPRESS_TIMEOUT_MS = 30_000;

const CATEGORIES = [
  'Frutas y Verduras',
  'Lácteos',
  'Carnicería',
  'Pescadería',
  'Panadería y Tortillería',
  'Granos y Legumbres',
  'Cereales y Desayunos',
  'Enlatados',
  'Congelados',
  'Snacks y Dulces',
  'Condimentos y Salsas',
  'Bebidas',
  'Limpieza',
  'Higiene y Cuidado',
  'Mascotas',
  'Otro',
];

interface Props {
  readonly product?: Product;
  readonly inHousehold?: boolean;
  /** false when editing a product another household member shared with me:
   * the edit is allowed, but the sharing toggle belongs to the owner. */
  readonly isOwner?: boolean;
}

// fetch() rejects with TypeError ("Failed to fetch") on network-level failures —
// surface those in Spanish instead of the raw browser message.
function toFriendlyError(err: unknown, fallback: string): string {
  if (err instanceof TypeError) {
    return 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.';
  }
  return err instanceof Error ? err.message : fallback;
}

interface LoadedImage {
  img: HTMLImageElement;
  release: () => void;
}

function loadImageFromBlob(file: Blob): Promise<LoadedImage> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new globalThis.Image();
    let settled = false;
    const release = () => URL.revokeObjectURL(url);

    img.onload = () => {
      if (settled) return;
      // Use img.decode() to ensure pixel data is available (prevents naturalWidth=0 on async decode)
      const decoded = typeof img.decode === 'function' ? img.decode() : Promise.resolve();
      decoded.then(() => {
        if (settled) return;
        settled = true;
        if (img.naturalWidth === 0 || img.naturalHeight === 0) {
          release();
          reject(new Error('No se pudo procesar la imagen'));
          return;
        }
        resolve({ img, release });
      }).catch(() => {
        if (settled) return;
        settled = true;
        release();
        reject(new Error('No se pudo procesar la imagen'));
      });
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      release();
      reject(new Error('No se pudo procesar la imagen'));
    };

    img.src = url;
  });
}

const LARGE_PHOTO_BYTES = 1_000_000;
// Pre-scale to 2× the output size: keeps quality for the final downscale
// while bounding the decoded buffer to a few MB.
const PRESCALE_DIMENSION = MAX_OUTPUT_DIMENSION * 2;

/**
 * Decode the image, downscaling inside the decoder when the file is large.
 * A 12 MP camera photo decoded at full size needs ~50 MB of pixel buffer —
 * the main "no hay suficiente memoria" source on mobile.
 */
async function decodeBitmap(file: Blob): Promise<ImageBitmap> {
  if (file.size > LARGE_PHOTO_BYTES) {
    try {
      return await createImageBitmap(file, { resizeWidth: PRESCALE_DIMENSION, resizeQuality: 'medium' });
    } catch {
      // Older browsers without resize support — decode at full size below
    }
  }
  return createImageBitmap(file);
}

async function compressViaImageBitmap(file: Blob): Promise<string> {
  const bitmap = await decodeBitmap(file);
  if (bitmap.width === 0 || bitmap.height === 0) {
    bitmap.close();
    throw new Error('No se pudo procesar la imagen');
  }
  const sizes = [MAX_OUTPUT_DIMENSION, 384, 256];
  let lastErr: unknown;
  try {
    for (const size of sizes) {
      const canvas = document.createElement('canvas');
      try {
        const { w, h } = fitWithin(bitmap.width, bitmap.height, size);
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas no disponible');
        ctx.drawImage(bitmap, 0, 0, w, h);
        return await canvasToJpegDataUrl(canvas);
      } catch (err) {
        lastErr = err;
      } finally {
        // Free the canvas before the next (smaller) attempt — critical on
        // low-memory mobile devices to avoid "falta de memoria" errors.
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  } finally {
    bitmap.close();
  }
  throw lastErr instanceof Error ? lastErr : new Error('No se pudo procesar la imagen');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo procesar la imagen'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('No se pudo procesar la imagen'));
        return;
      }
      resolve(result);
    };
    reader.readAsDataURL(blob);
  });
}

function canvasToJpegDataUrl(canvas: HTMLCanvasElement): Promise<string> {
  // toBlob es mucho más estable en iOS Safari que toDataURL con imágenes grandes
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('No se pudo procesar la imagen'));
            return;
          }
          blobToDataUrl(blob).then(resolve, reject);
        },
        'image/jpeg',
        PRODUCT_PHOTO_QUALITY,
      );
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/jpeg', PRODUCT_PHOTO_QUALITY);
      if (!dataUrl || dataUrl === 'data:,') {
        reject(new Error('No se pudo procesar la imagen'));
        return;
      }
      resolve(dataUrl);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('No se pudo procesar la imagen'));
    }
  });
}

async function drawToJpegAtMax(img: HTMLImageElement, max: number): Promise<string> {
  const { w, h } = fitWithin(img.naturalWidth, img.naturalHeight, max);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas no disponible');
    ctx.drawImage(img, 0, 0, w, h);
    return await canvasToJpegDataUrl(canvas);
  } finally {
    // Release canvas pixels once the JPEG is encoded so a failed retry doesn't
    // keep stacking large buffers in memory.
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function compressLoadedImage(img: HTMLImageElement): Promise<string> {
  // Si el primer intento falla por OOM en móvil, reintentar con tamaños menores
  const sizes = [MAX_OUTPUT_DIMENSION, 384, 256];
  let lastErr: unknown;
  for (const size of sizes) {
    try {
      return await drawToJpegAtMax(img, size);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('No se pudo procesar la imagen');
}

// Fallback: lee el archivo como data URL y lo carga en un <img>.
// Funciona con HEIC en iOS Safari cuando el object URL falla.
function loadImageViaDataUrl(file: Blob): Promise<LoadedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.onload = (e) => onReaderLoad(e, resolve, reject);
    reader.readAsDataURL(file);
  });
}

function onReaderLoad(
  e: ProgressEvent<FileReader>,
  resolve: (v: LoadedImage) => void,
  reject: (err: Error) => void,
): void {
  const src = e.target?.result;
  if (typeof src !== 'string' || !src) {
    reject(new Error('No se pudo leer el archivo'));
    return;
  }
  const img = new globalThis.Image();
  let settled = false;
  img.onload = () => {
    if (settled) return;
    settled = true;
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      reject(new Error('No se pudo procesar la imagen'));
      return;
    }
    resolve({ img, release: noop });
  };
  img.onerror = () => {
    if (settled) return;
    settled = true;
    reject(new Error('No se pudo procesar la imagen'));
  };
  img.src = src;
}

function noop(): void { /* data URL — nada que liberar */ }

async function loadAndCompressInner(file: File): Promise<string> {
  // 0. createImageBitmap — nativo del browser, decodifica HEIC en iOS Safari 15+
  if (typeof createImageBitmap !== 'undefined') {
    try {
      return await compressViaImageBitmap(file);
    } catch { /* fall through */ }
  }

  // 1. Object URL → <img> element
  let loaded: LoadedImage | null = null;
  try {
    loaded = await loadImageFromBlob(file);
  } catch {
    // 2. FileReader → data URL → <img>
    try {
      loaded = await loadImageViaDataUrl(file);
    } catch {
      // 3. Último recurso: servidor HEIC (valida tamaño ≤4 MB por límite Vercel)
      if (!isHeicFile(file)) throw new Error('No se pudo procesar la imagen');
      const jpegBlob = await convertHeicToJpegBlob(file).catch((err: unknown) => {
        throw err instanceof Error ? err : new Error(
          'No se pudo convertir la foto HEIC. Cambia el formato de la cámara a JPEG (desactiva HEIF/alta eficiencia) y vuelve a intentarlo.',
        );
      });
      loaded = await loadImageFromBlob(jpegBlob);
    }
  }
  try {
    return await compressLoadedImage(loaded.img);
  } finally {
    loaded.release();
  }
}

function compressImage(file: File): Promise<string> {
  return withTimeout(loadAndCompressInner(file), COMPRESS_TIMEOUT_MS, 'La compresión de la imagen');
}

/**
 * Sube la foto ya comprimida y devuelve su URL, o null si no se pudo.
 *
 * Devolver null en vez de lanzar es deliberado: si el almacenamiento no está
 * configurado o falla la red, el producto se guarda igual con la imagen
 * embebida (el comportamiento anterior). Es mejor una fila pesada que un
 * usuario que no puede guardar su producto.
 */
async function uploadPhoto(jpeg: Blob): Promise<string | null> {
  try {
    const body = new FormData();
    body.append('file', jpeg, 'photo.jpg');

    const res = await fetch('/api/upload/photo', { method: 'POST', body, credentials: 'include' });
    if (!res.ok) return null;

    const json = (await res.json()) as { url?: string };
    return typeof json.url === 'string' ? json.url : null;
  } catch {
    return null;
  }
}

export default function ProductForm({ product, inHousehold, isOwner = true }: Props) {
  const router = useRouter();
  const { celebrate } = useCelebration();
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  // Opt-in sharing: new products start private; editing shows the product's
  // current setting so a legacy product is never shared just by being saved.
  const [isPrivate, setIsPrivate] = useState(product?.isPrivate ?? true);

  const [form, setForm] = useState<CreateProductDto>({
    name: product?.name ?? '',
    description: product?.description ?? '',
    category: product?.category ?? '',
    currentQuantity: product?.currentQuantity ?? 0,
    minQuantity: product?.minQuantity ?? 1,
    unit: product?.unit ?? 'unidades',
    photoUrl: product?.photoUrl ?? undefined,
  });

  const [photoPreview, setPhotoPreview] = useState<string | null>(product?.photoUrl ?? null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * El nombre ya está en la despensa y hay que preguntar: ¿otra marca, o la
   * misma? El usuario da de alta el mismo nombre A PROPÓSITO cuando es otra
   * marca («hay muchas marcas de mantequilla o de huevos»), así que ni se crea
   * a ciegas ni se fusiona a sus espaldas. null = no hay nada que preguntar.
   */
  const [repetido, setRepetido] = useState<{
    id: string;
    name: string;
    photoUrl: string | null;
  } | null>(null);
  /** La marca que distingue a esta de la que ya tiene. Opcional. */
  const [marca, setMarca] = useState('');
  const [camaraAbierta, setCamaraAbierta] = useState(false);

  /**
   * Vista previa al instante y subida. Lo comparten la galería, que antes
   * comprime el archivo, y la cámara de la página, que ya entrega la foto a
   * su medida.
   */
  async function guardarFoto(dataUrl: string, jpeg: Blob) {
    // Vista previa inmediata con la copia local: subir tarda y el usuario
    // debe ver su foto al instante.
    setPhotoPreview(dataUrl);

    // La foto va al almacenamiento de archivos y en el producto se guarda
    // solo la URL. Guardarla embebida engordaba la fila ~200 KB y cada
    // lectura de la lista la arrastraba entera. Si el almacenamiento no está
    // configurado se cae al modo anterior para no bloquear el guardado.
    const uploaded = await uploadPhoto(jpeg);
    setForm((f) => ({ ...f, photoUrl: uploaded ?? dataUrl }));
  }

  /**
   * La cámara se abre DENTRO de la página. La del sistema (`capture`) hacía
   * que Android cerrara Chrome para hacerle sitio y la foto volvía a una
   * página muerta: «falta de memoria». Ver `lib/photo-capture.ts`. Sin
   * cámara en la página (navegador viejo, http) queda la del sistema.
   */
  function abrirCamara() {
    setError(null);
    if (hasLiveCamera()) setCamaraAbierta(true);
    else cameraRef.current?.click();
  }

  async function handleCameraCapture(photo: Blob) {
    setCamaraAbierta(false);
    setUploading(true);
    setError(null);
    try {
      await guardarFoto(await blobToDataUrl(photo), photo);
    } catch (err) {
      setError(toFriendlyError(err, 'No se pudo procesar la imagen'));
    } finally {
      setUploading(false);
    }
  }

  async function handlePhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setError(null);

    try {
      const isImage = file.type.startsWith('image/') || file.type === '';
      if (!isImage && !isHeicFile(file)) {
        throw new Error(`Formato no compatible. Usa ${ACCEPTED_IMAGE_TYPES}.`);
      }

      if (file.size > MAX_IMAGE_FILE_SIZE) {
        throw new Error('La foto es muy pesada. Usa una imagen menor a 15 MB.');
      }

      const dataUrl = await compressImage(file);
      await guardarFoto(dataUrl, dataUrlToBlob(dataUrl));
    } catch (err) {
      setError(toFriendlyError(err, 'No se pudo procesar la imagen'));
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  async function handleSubmit(
    e: { preventDefault: () => void },
    /**
     * Lo que se decidió al preguntar. `nombre` sustituye al del campo (el
     * nombre con la marca añadida); `otraMarca` crea con el mismo nombre sin
     * volver a preguntar.
     */
    decision: { nombre?: string; otraMarca?: boolean } = {},
  ) {
    e.preventDefault();

    // The photo is still being compressed — submitting now would save the
    // product without its image. Wait for it to finish.
    if (uploading) {
      setError('Espera a que termine de procesarse la foto.');
      return;
    }

    setSaving(true);
    setError(null);

    if (!form.name?.trim()) {
      setError('El nombre del producto es obligatorio');
      setSaving(false);
      return;
    }

    try {
      // Direct route — the /api/proxy indirection costs an extra serverless
      // invocation + internal HTTP hop per save.
      const url = product
        ? `/api/products/${product.id}`
        : `/api/products`;

      const res = await fetch(url, {
        method: product ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        // The sharing flag only travels when I own the product — the server
        // ignores it otherwise, but no need to send it at all.
        body: JSON.stringify({
          ...(isOwner ? { ...form, isPrivate } : form),
          ...(decision.nombre ? { name: decision.nombre } : {}),
          ...(decision.otraMarca ? { otraMarca: true } : {}),
        }),
      });

      // Ese nombre ya existe: el servidor no ha escrito nada y devuelve cuál es.
      // Se pregunta aquí mismo, en el sitio del botón de guardar.
      if (!product && res.status === 409) {
        const data = (await res.json()) as {
          existing?: { id?: unknown; name?: unknown; photoUrl?: unknown };
        };
        const ex = data.existing;
        if (ex && typeof ex.id === 'string') {
          haptic(12);
          setMarca('');
          setRepetido({
            id: ex.id,
            name: typeof ex.name === 'string' ? ex.name : (form.name ?? '').trim(),
            photoUrl: typeof ex.photoUrl === 'string' ? ex.photoUrl : null,
          });
          return;
        }
      }

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.message ?? 'Error al guardar');
      }

      // Navigate first, then refresh so the *destination* (/products) re-fetches
      // fresh server data. Refreshing before the push only revalidates the form
      // route and lands on a stale, cached product list.
      // Solo al DAR DE ALTA, no al editar: celebrar cada corrección de una
      // cantidad convertiría la fiesta en ruido. Va antes de navegar y se ve
      // igual: la capa vive en el layout, así que sobrevive al cambio de
      // pantalla y se luce sobre la despensa donde el producto acaba de caer.
      if (!product) {
        playSound('pop');
        haptic([12, 30, 12]);
        celebrate({
          emoji: categoryEmoji(form.category),
          title: '¡A la despensa!',
          detail: form.name?.trim() || undefined,
          confetti: true,
        });
      }

      router.push('/products');
      router.refresh();
    } catch (err) {
      setError(toFriendlyError(err, 'Error al guardar'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && (
        <div className="px-4 py-3 bg-blue-50 border border-blue-200 rounded-xl text-blue-700 text-sm">
          {error}
        </div>
      )}

      {/* ─── Photo upload ──────────────────────────────────────────────────── */}
      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">
          Foto del producto
        </span>
        <div className="border-2 border-dashed border-slate-200 rounded-2xl p-4">
          {uploading ? (
            <div className="py-6 text-center" aria-live="polite">
              <div className="w-8 h-8 mx-auto rounded-full border-4 border-brand-200 border-t-brand-500 animate-spin" />
              <p className="text-sm text-slate-400 mt-3">Optimizando foto…</p>
            </div>
          ) : photoPreview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={photoPreview}
              alt="preview"
              className="h-32 object-contain mx-auto rounded-xl"
            />
          ) : (
            <div className="py-6 text-center">
              <span className="text-3xl"><Icono e="📷" className="h-8 w-8" /></span>
              <p className="text-sm text-slate-400 mt-2">Agrega una foto</p>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={abrirCamara}
              disabled={uploading}
              className="flex items-center justify-center gap-1.5 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cámara
            </button>
            <button
              type="button"
              onClick={() => galleryRef.current?.click()}
              disabled={uploading}
              className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-brand-300 text-brand-600 hover:bg-brand-50 text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Galería
            </button>
          </div>

          {/* La cámara del sistema: ya solo de respaldo (ver `abrirCamara`). */}
          <input
            ref={cameraRef}
            type="file"
            accept="image/*,.heic,.heif"
            capture="environment"
            className="hidden"
            onChange={handlePhotoChange}
          />
          <input
            ref={galleryRef}
            type="file"
            accept="image/*,.heic,.heif"
            className="hidden"
            onChange={handlePhotoChange}
          />
          <p className="mt-3 text-xs text-slate-400 text-center">
            Formatos: {ACCEPTED_IMAGE_TYPES}. La app los optimiza y los guarda como JPEG.
          </p>
        </div>
        {camaraAbierta && (
          <ProductCamera
            onCapture={(photo) => void handleCameraCapture(photo)}
            onClose={() => setCamaraAbierta(false)}
            // Los selectores nativos se abren aquí mismo, dentro del toque:
            // tras un `await` el navegador ya no los dejaría abrirse.
            onGallery={() => {
              setCamaraAbierta(false);
              galleryRef.current?.click();
            }}
            onSystemCamera={() => {
              setCamaraAbierta(false);
              cameraRef.current?.click();
            }}
          />
        )}
      </div>

      {/* ─── Name ─────────────────────────────────────────────────────────── */}
      <div>
        <label htmlFor="product-name" className="block text-sm font-medium text-slate-700 mb-1">
          Nombre *
        </label>
        <input
          id="product-name"
          required
          value={form.name}
          onChange={(e) => {
            setForm((f) => ({ ...f, name: e.target.value }));
            // Otro nombre, otra pregunta: la de «ya tienes X» ya no aplica.
            setRepetido(null);
          }}
          placeholder="Ej: Leche"
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-slate-800 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-300 transition"
        />
      </div>

      {/* ─── Category ─────────────────────────────────────────────────────── */}
      <div>
        <label htmlFor="product-category" className="block text-sm font-medium text-slate-700 mb-1">Categoría</label>
        <select
          id="product-category"
          value={CATEGORIES.includes(form.category ?? '') ? (form.category ?? '') : '__other__'}
          onChange={(e) => {
            if (e.target.value === '__other__') {
              setForm((f) => ({ ...f, category: '' }));
            } else {
              setForm((f) => ({ ...f, category: e.target.value }));
            }
          }}
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-300 transition bg-white"
        >
          <option value="">— Sin categoría —</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
          <option value="__other__">Otra…</option>
        </select>
        {(!CATEGORIES.includes(form.category ?? '') && form.category !== undefined) && (
          <input
            type="text"
            value={form.category}
            onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
            placeholder="Escribe la categoría…"
            className="mt-2 w-full px-3 py-2.5 rounded-xl border border-slate-200 text-slate-800 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-300 transition"
          />
        )}
      </div>

      {/* ─── Description ──────────────────────────────────────────────────── */}
      <div>
        <label htmlFor="product-desc" className="block text-sm font-medium text-slate-700 mb-1">Descripción</label>
        <textarea
          id="product-desc"
          rows={2}
          value={form.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          placeholder="Descripción opcional..."
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-slate-800 placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-300 transition resize-none"
        />
      </div>

      {/* ─── Sharing toggle (household + owner only — on create and edit) ─── */}
      {inHousehold && isOwner && (
        <button
          type="button"
          onClick={() => setIsPrivate((v) => !v)}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border transition ${
            isPrivate
              ? 'border-brand-400 bg-brand-50 dark:bg-brand-900/20'
              : 'border-slate-200 bg-slate-50 dark:bg-slate-800'
          }`}
        >
          <div className="flex items-center gap-3">
            <Icono e={isPrivate ? '🔒' : '👥'} />
            <div className="text-left">
              <p className={`text-sm font-semibold ${ isPrivate ? 'text-brand-600 dark:text-brand-400' : 'text-slate-700 dark:text-slate-200' }`}>
                {isPrivate ? 'Solo para mí' : 'Compartido con el hogar'}
              </p>
              <p className="text-xs text-slate-400">
                {isPrivate ? 'Tu familia no verá este producto' : 'Visible para todos en tu hogar'}
              </p>
            </div>
          </div>
          <div className={`w-11 h-6 rounded-full transition-colors ${ isPrivate ? 'bg-brand-500' : 'bg-slate-300 dark:bg-slate-600' }`}>
            <div className={`w-5 h-5 bg-white rounded-full shadow mt-0.5 transition-transform ${ isPrivate ? 'translate-x-5' : 'translate-x-0.5' }`} />
          </div>
        </button>
      )}

      {/* ─── Submit ───────────────────────────────────────────────────────── */}
      {repetido ? (
        /* Ocupa el sitio del botón de guardar: es la misma decisión, y así no
           hay un botón de «Agregar» que vuelva a chocar con el mismo nombre. */
        <div
          role="group"
          aria-label={`Ya tienes ${repetido.name}`}
          className="rounded-2xl border border-sky-200 bg-sky-50 p-4 space-y-3"
        >
          <div className="flex items-center gap-3">
            {repetido.photoUrl ? (
              // `next/image`, como las tarjetas de la despensa: sirve la foto desde
              // el propio dominio. Con un `<img>` directo al host de Blob, en el
              // navegador de pruebas la miniatura salía rota.
              <span className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 bg-white">
                <Image src={repetido.photoUrl} alt="" fill sizes="48px" className="object-cover" />
              </span>
            ) : (
              <span className="emoji-sobrio w-12 h-12 rounded-xl bg-white flex items-center justify-center text-2xl shrink-0" aria-hidden="true">
                {categoryEmoji(form.category)}
              </span>
            )}
            <p className="text-sm text-slate-700">
              Ya tienes <span className="font-bold text-slate-900">«{repetido.name}»</span>.
            </p>
          </div>

          {/* La marca es opcional, pero es lo que distingue las dos fichas en la
              lista, en el súper y al leer un ticket: «Mantequilla» dos veces
              solo se diferencia por la foto. */}
          <input
            aria-label="Marca"
            value={marca}
            onChange={(e) => setMarca(e.target.value)}
            placeholder="Marca (opcional)"
            className="w-full px-3 py-2.5 rounded-xl border border-sky-200 bg-white text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-300 transition"
          />

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                haptic(10);
                router.push(`/products/${repetido.id}`);
              }}
              className="py-3 rounded-xl border border-sky-200 bg-white text-slate-700 text-sm font-semibold active:scale-[0.98] transition"
            >
              Es la misma
            </button>
            <button
              type="button"
              disabled={saving || uploading}
              onClick={() => {
                const conMarca = marca.trim();
                const base = (form.name ?? '').trim();
                if (conMarca) {
                  // Con marca el nombre ya es otro, y se comprueba como uno
                  // nuevo: si «Mantequilla Kerrygold» también existe, se vuelve
                  // a preguntar en vez de duplicarla.
                  const nombre = `${base} ${conMarca}`;
                  setForm((f) => ({ ...f, name: nombre }));
                  setRepetido(null);
                  void handleSubmit({ preventDefault: () => undefined }, { nombre });
                } else {
                  setRepetido(null);
                  void handleSubmit({ preventDefault: () => undefined }, { otraMarca: true });
                }
              }}
              className="py-3 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold transition-colors disabled:opacity-50 active:scale-[0.98]"
            >
              Agregar otra marca
            </button>
          </div>
        </div>
      ) : (
        <button
          type="submit"
          disabled={saving || uploading}
          className="w-full bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {getSubmitLabel(saving, Boolean(product))}
        </button>
      )}
    </form>
  );
}

function getSubmitLabel(saving: boolean, isEditing: boolean): string {
  if (saving) return 'Guardando...';
  return isEditing ? 'Actualizar producto' : 'Agregar producto';
}
