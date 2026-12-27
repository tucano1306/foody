'use client';

import Icono from '@/components/ui/Icono';
import { useState } from 'react';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY, fmtMoney } from '@/components/finance/finance-ui';
import { useToast } from '@/components/ui/Toast';
import { CATEGORIAS_CON_TOPE, categoria, gastoPorCategoria, mesAnteriorA, type GastoDelMes } from '@/lib/dinero';
import { parseMoney } from '@/lib/money-input';
import { guardar } from './guardar';

interface Props {
  readonly topes: Readonly<Record<string, number>>;
  readonly gastos: readonly GastoDelMes[];
  readonly mes: string;
  readonly onClose: () => void;
  readonly onGuardado: () => void;
}

/** Cuánto quieres gastar como mucho en cada cosa. Vacío es sin tope. */
export default function TopesSheet({ topes, gastos, mes, onClose, onGuardado }: Props) {
  const toast = useToast();
  const [textos, setTextos] = useState<Record<string, string>>(() =>
    Object.fromEntries(CATEGORIAS_CON_TOPE.map((c) => [c, topes[c] ? String(topes[c]) : ''])),
  );
  const [ocupado, setOcupado] = useState(false);
  // Lo del mes pasado al lado: sin una referencia, un tope se pone a ojo.
  const pasado = new Map(gastoPorCategoria(gastos, mesAnteriorA(mes)).map((l) => [l.categoria, l.total]));

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setOcupado(true);
    try {
      const nuevos = Object.fromEntries(
        Object.entries(textos).map(([c, t]) => [c, parseMoney(t) ?? 0]).filter(([, n]) => (n as number) > 0),
      );
      await guardar('/api/finance/ajustes', 'PUT', { topes: nuevos });
      onGuardado();
      onClose();
    } catch (err) {
      toast.show((err as Error).message, 'error');
      setOcupado(false);
    }
  }

  return (
    <ModalShell
      title="Tope de cada mes"
      emoji="🥧"
      onClose={onClose}
      footer={
        <button type="submit" form="topes-dinero" disabled={ocupado} className={`w-full rounded-2xl py-3 text-sm font-bold disabled:opacity-50 ${BTN_PRIMARY}`}>
          {ocupado ? 'Guardando…' : 'Guardar'}
        </button>
      }
    >
      <form id="topes-dinero" onSubmit={(e) => void enviar(e)} className="space-y-3">
        {CATEGORIAS_CON_TOPE.map((c) => (
          <label key={c} className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="flex items-center gap-3 text-sm font-bold text-black"><Icono e={categoria(c).emoji} /> {categoria(c).nombre}</span>
              <span className="block text-[11px] text-slate-600">El mes pasado {fmtMoney(pasado.get(c) ?? 0)}</span>
            </span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="Sin tope"
              aria-label={`Tope de ${categoria(c).nombre}`}
              value={textos[c]}
              onChange={(e) => setTextos((p) => ({ ...p, [c]: e.target.value }))}
              className="w-32 rounded-2xl border border-sky-200 bg-[var(--surface-2)] px-3 py-2.5 text-right font-bold tabular-nums text-black placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-300"
            />
          </label>
        ))}
      </form>
    </ModalShell>
  );
}
