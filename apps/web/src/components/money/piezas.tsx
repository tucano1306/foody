'use client';

import Icono from '@/components/ui/Icono';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRightIcon } from '@heroicons/react/24/solid';
import { CARD, NUM } from '@/components/finance/finance-ui';
import { OBJETIVOS, type ObjetivoId } from '@/lib/dinero';

/** Un bloque de «Mi dinero»: su título y, si hay más que ver, a dónde lleva. */
export function Bloque({ id, titulo, href, irA, children }: {
  readonly id: ObjetivoId | `g:${string}`;
  /** Solo las gráficas fijadas: el de los demás está en `OBJETIVOS`. */
  readonly titulo?: string;
  readonly href?: string;
  readonly irA?: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={`dinero-${id}`} className={`rounded-3xl p-5 ${CARD}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id={`dinero-${id}`} className={`text-base font-black ${NUM}`}>{titulo ?? OBJETIVOS.find((o) => o.id === id)?.bloque}</h2>
        {href && (
          <Link href={href} className="-my-2 flex shrink-0 items-center gap-0.5 py-2 text-xs font-bold text-[var(--accent)]">
            {irA} <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

export function Fila({ emoji, titulo, detalle, valor, nota, onClick }: {
  readonly emoji?: string;
  readonly titulo: string;
  readonly detalle?: ReactNode;
  readonly valor: string;
  readonly nota?: string;
  readonly onClick?: () => void;
}) {
  const dentro = (
    <>
      {emoji && <Icono e={emoji} />}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold leading-snug text-black">{titulo}</span>
        {detalle && <span className="block text-xs text-slate-600">{detalle}</span>}
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-sm font-black tabular-nums text-black">{valor}</span>
        {nota && <span className="block text-[11px] text-slate-600">{nota}</span>}
      </span>
    </>
  );
  return (
    <li>
      {onClick ? (
        <button type="button" onClick={onClick} className="flex w-full items-center gap-3 py-2.5 text-left">{dentro}</button>
      ) : (
        <div className="flex items-center gap-3 py-2.5">{dentro}</div>
      )}
    </li>
  );
}

/** Una barra sobre su carril. `parte` va de 0 a 1; pasarse se dice con texto. */
export function Barra({ parte, pasada = false }: { readonly parte: number; readonly pasada?: boolean }) {
  return (
    <span className="block h-2 w-full overflow-hidden rounded-full bg-sky-100">
      <span
        className={`block h-full rounded-full ${pasada ? 'bg-[var(--ink)]' : 'bg-[#3f5f8a]'}`}
        style={{ width: `${Math.min(100, Math.max(2, parte * 100))}%` }}
      />
    </span>
  );
}

export function Dato({ etiqueta, valor }: { readonly etiqueta: string; readonly valor: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-[var(--surface-2)] px-3.5 py-3">
      <p className="text-[11px] font-bold text-slate-600">{etiqueta}</p>
      <p className="text-lg font-black tabular-nums text-black">{valor}</p>
    </div>
  );
}

/** Barras de un solo tono con su cifra al lado: se leen sin ejes ni leyenda. */
export function Barras({ filas }: { readonly filas: readonly { clave: string; nombre: string; valor: number; texto: string }[] }) {
  const tope = Math.max(1, ...filas.map((f) => f.valor));
  return (
    <ul className="space-y-2.5">
      {filas.map((f) => (
        <li key={f.clave}>
          <div className="mb-1 flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-xs font-bold text-slate-700">{f.nombre}</span>
            <span className="shrink-0 text-xs font-black tabular-nums text-black">{f.texto}</span>
          </div>
          <span className="block h-2.5 rounded-r bg-[#3f5f8a]" style={{ width: `${f.valor > 0 ? Math.max(1.5, (f.valor / tope) * 100) : 0}%` }} />
        </li>
      ))}
    </ul>
  );
}
