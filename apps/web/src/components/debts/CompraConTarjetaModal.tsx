'use client';

import { useState } from 'react';
import type { DebtWithProjection } from '@/lib/debt-data';
import { cardTitle, enPromocion } from '@/lib/card-payment';
import { tramoParaComprar } from '@/lib/compra-tarjeta';
import { toDateKey } from '@/lib/debt-engine';
import { haptic } from '@/lib/haptic';
import { parseMoney } from '@/lib/money-input';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY, fmtDateFull } from './debt-ui';

interface Props {
  /** Los saldos de la tarjeta, también los que están en cero. */
  readonly tramos: readonly DebtWithProjection[];
  readonly onClose: () => void;
  readonly onSaved: (debt: DebtWithProjection) => void;
}

/** Apuntar una compra en la tarjeta, sin tener que saber a qué saldo va. */
export default function CompraConTarjetaModal({ tramos, onClose, onSaved }: Props) {
  const hoy = toDateKey(new Date());
  const [monto, setMonto] = useState('');
  const [nota, setNota] = useState('');
  const [destino, setDestino] = useState(tramoParaComprar(tramos, hoy)?.id ?? '');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const elegido = tramos.find((t) => t.id === destino);
  const alCero = elegido ? enPromocion(elegido, hoy) : false;

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    const amount = parseMoney(monto);
    if (amount === null || amount <= 0) {
      setError('Escribe cuánto gastaste');
      return;
    }
    setGuardando(true);
    setError(null);
    try {
      const res = await fetch(`/api/debts/${destino}/movements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ kind: 'charge', amount, note: nota.trim() || null }),
      });
      const data = (await res.json().catch(() => ({}))) as DebtWithProjection & { message?: string };
      if (!res.ok) throw new Error(data.message ?? 'No se pudo apuntar la compra');
      haptic([10, 30, 10]);
      onSaved(data);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  const campo = 'w-full rounded-2xl border border-sky-200 bg-white px-3.5 py-3 text-base font-bold text-black focus:border-sky-400 focus:outline-none';

  return (
    <ModalShell
      title="Apuntar una compra"
      subtitle={cardTitle(tramos)}
      emoji="🛒"
      onClose={onClose}
      footer={
        <button type="submit" form="compra-tarjeta" disabled={guardando} className={`w-full rounded-2xl py-3.5 text-sm ${BTN_PRIMARY} disabled:opacity-40`}>
          {guardando ? 'Guardando…' : 'Apuntar la compra'}
        </button>
      }
    >
      <form id="compra-tarjeta" onSubmit={(e) => void guardar(e)} className="flex flex-col gap-4">
        <input
          type="text"
          inputMode="decimal"
          value={monto}
          onChange={(e) => setMonto(e.target.value)}
          placeholder="$0.00"
          aria-label="Cuánto gastaste"
          className={`${campo} text-2xl`}
        />
        <input
          type="text"
          value={nota}
          maxLength={200}
          onChange={(e) => setNota(e.target.value)}
          placeholder="¿Dónde?"
          aria-label="Dónde fue la compra"
          className={campo}
        />
        {tramos.length > 1 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-bold text-slate-600">Va al saldo</legend>
            {tramos.map((t) => (
              <label key={t.id} className="flex items-center gap-3 rounded-2xl bg-white px-3.5 py-3 text-sm font-semibold text-black ring-1 ring-sky-100">
                <input type="radio" name="destino" value={t.id} checked={destino === t.id} onChange={() => setDestino(t.id)} />
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span className="shrink-0 text-xs text-slate-600">{enPromocion(t, hoy) ? '0 %' : `${t.rate} %`}</span>
              </label>
            ))}
          </fieldset>
        )}
        {alCero && elegido?.promoEndsOn && (
          <p className="rounded-2xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-semibold text-blue-800">
            Solo si tu 0 % hasta el {fmtDateFull(elegido.promoEndsOn)} también cubre compras. Míralo en tu estado de cuenta.
          </p>
        )}
        {error && <p role="alert" className="text-sm font-semibold text-blue-800">{error}</p>}
      </form>
    </ModalShell>
  );
}
