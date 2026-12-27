'use client';

import { useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, XMarkIcon } from '@heroicons/react/24/solid';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY } from '@/components/finance/finance-ui';
import { useToast } from '@/components/ui/Toast';
import { OBJETIVOS, idDePieza, type Pieza } from '@/lib/dinero';
import { haptic } from '@/lib/haptic';
import { guardar } from './guardar';

const nombreDe = (p: Pieza) => {
  if (typeof p !== 'string') return `📊 ${p.titulo}`;
  const o = OBJETIVOS.find((x) => x.id === p);
  return `${o?.emoji} ${o?.bloque}`;
};

const BOTON = 'grid h-11 w-11 shrink-0 place-items-center rounded-full text-[var(--ink-muted)] disabled:opacity-25';

/** Poner, quitar y cambiar de sitio los bloques de la página. */
export default function PaginaSheet({ pagina, onClose, onGuardado }: {
  readonly pagina: readonly Pieza[];
  readonly onClose: () => void;
  readonly onGuardado: () => void;
}) {
  const toast = useToast();
  const [piezas, setPiezas] = useState<readonly Pieza[]>(pagina);
  const [guardando, setGuardando] = useState(false);
  const faltan = OBJETIVOS.filter((o) => !piezas.includes(o.id));

  function mover(i: number, a: number) {
    haptic(8);
    setPiezas((prev) => {
      const next = [...prev];
      [next[i], next[a]] = [next[a], next[i]];
      return next;
    });
  }

  async function listo() {
    setGuardando(true);
    try {
      await guardar('/api/finance/ajustes', 'PUT', { pagina: piezas });
      onGuardado();
      onClose();
    } catch (err) {
      toast.show((err as Error).message, 'error');
      setGuardando(false);
    }
  }

  return (
    <ModalShell
      title="Tu página"
      emoji="🧩"
      onClose={onClose}
      footer={
        <button type="button" onClick={() => void listo()} disabled={guardando || piezas.length === 0} className={`w-full rounded-2xl py-3.5 text-sm font-bold disabled:opacity-50 ${BTN_PRIMARY}`}>
          {guardando ? 'Guardando…' : 'Listo'}
        </button>
      }
    >
      <ul className="divide-y divide-[var(--line)]">
        {piezas.map((p, i) => (
          <li key={idDePieza(p)} className="flex items-center">
            <span className="min-w-0 flex-1 text-sm font-bold text-black">{nombreDe(p)}</span>
            <button type="button" aria-label={`Subir ${nombreDe(p)}`} disabled={i === 0} onClick={() => mover(i, i - 1)} className={BOTON}><ArrowUpIcon className="h-4 w-4" /></button>
            <button type="button" aria-label={`Bajar ${nombreDe(p)}`} disabled={i === piezas.length - 1} onClick={() => mover(i, i + 1)} className={BOTON}><ArrowDownIcon className="h-4 w-4" /></button>
            <button type="button" aria-label={`Quitar ${nombreDe(p)}`} onClick={() => setPiezas((prev) => prev.filter((x) => x !== p))} className={BOTON}><XMarkIcon className="h-4 w-4" /></button>
          </li>
        ))}
      </ul>
      {faltan.length > 0 && (
        <>
          <h3 className="mt-5 text-xs font-bold text-slate-600">Añadir</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {faltan.map((o) => (
              <button key={o.id} type="button" onClick={() => setPiezas((prev) => [...prev, o.id])} className="rounded-full border border-sky-200 bg-white px-4 py-2.5 text-sm font-bold text-black">
                ＋ {o.bloque}
              </button>
            ))}
          </div>
        </>
      )}
      <p className="mt-5 text-xs text-slate-600">¿Quieres otra gráfica? Pídesela a Claude y fíjala aquí.</p>
    </ModalShell>
  );
}
