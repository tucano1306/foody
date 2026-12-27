'use client';

import Icono from '@/components/ui/Icono';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_SOFT, fmtMoneyFine } from '@/components/finance/finance-ui';
import { fechaCorta } from '@/components/finance/ahorro-ui';
import { categoria } from '@/lib/dinero';
import { filtrar, hrefDe, type Filtro, type Movimiento } from '@/lib/dinero-movimientos';

const DE_UNA_VEZ = 60;

/** Lo que hay detrás de una cifra, y el buscador de todo lo apuntado. */
export default function MovimientosSheet({ titulo, filtro, movimientos, hoy, onClose }: {
  readonly titulo: string;
  readonly filtro: Filtro;
  readonly movimientos: readonly Movimiento[];
  readonly hoy: string;
  readonly onClose: () => void;
}) {
  const [texto, setTexto] = useState('');
  const [cuantos, setCuantos] = useState(DE_UNA_VEZ);
  const lista = useMemo(() => filtrar(movimientos, { ...filtro, texto }), [movimientos, filtro, texto]);
  const gasto = lista.filter((m) => m.tipo === 'gasto').reduce((n, m) => n + m.monto, 0);

  return (
    <ModalShell title={titulo} emoji="🔎" onClose={onClose}>
      <input
        type="search"
        autoComplete="off"
        placeholder="Busca un sitio o un importe"
        aria-label="Buscar movimientos"
        value={texto}
        onChange={(e) => { setTexto(e.target.value); setCuantos(DE_UNA_VEZ); }}
        className="w-full rounded-2xl border border-sky-200 bg-[var(--surface-2)] px-4 py-3 text-base text-black placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-300"
      />
      <p className="mt-3 text-xs font-bold text-slate-600">
        {lista.length === 0 ? 'Nada apuntado con eso.' : `${lista.length} ${lista.length === 1 ? 'movimiento' : 'movimientos'}${gasto > 0 ? ` · ${fmtMoneyFine(gasto)} de gasto` : ''}`}
      </p>
      <ul className="mt-1 divide-y divide-[var(--line)]">
        {lista.slice(0, cuantos).map((m) => {
          const c = categoria(m.categoria);
          return (
            <li key={`${m.origen}:${m.id}:${m.categoria}`}>
              <Link href={hrefDe(m)} className="flex items-center gap-3 py-2.5">
                <Icono e={c.emoji} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-black">{m.lugar}</span>
                  <span className="block text-xs text-slate-600">{fechaCorta(m.dia, hoy)} · {c.nombre}</span>
                </span>
                <span className="shrink-0 text-sm font-black tabular-nums text-black">{m.tipo === 'entro' ? '+' : ''}{fmtMoneyFine(m.monto)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {lista.length > cuantos && (
        <button type="button" onClick={() => setCuantos((n) => n + DE_UNA_VEZ)} className={`mt-3 w-full rounded-2xl py-3 text-sm font-bold ${BTN_SOFT}`}>
          Ver más
        </button>
      )}
    </ModalShell>
  );
}
