'use client';

import Icono from '@/components/ui/Icono';
import { useState } from 'react';
import type { Cuadre, SaldoReal } from '@/lib/ahorro';
import { parseMoney } from '@/lib/money-input';
import { useToast } from '@/components/ui/Toast';
import ModalShell from './ModalShell';
import { BTN_PRIMARY, LABEL, NUM, fmtMoney, fmtMoneyFine } from './finance-ui';
import { conSigno, fechaCorta, fraseDelCuadre } from './ahorro-ui';

interface Props {
  readonly recientes: readonly SaldoReal[];
  readonly cuadres: readonly Cuadre[];
  readonly deberiasTener: number | null;
  readonly hoy: string;
  /** Se guardó o se quitó un saldo: el Plan se relee. */
  readonly onCambio: () => void;
  readonly onClose: () => void;
}

/**
 * «¿Cuánto tienes ahorrado?»: lo que dice el banco, para compararlo con lo que
 * la app calcula.
 *
 * Crear lleva su botón, como en el resto de la app: un saldo es una cifra que
 * se mira en el banco y se confirma, no algo que se guarde al pasar.
 */
export default function SaldoSheet({ recientes, cuadres, deberiasTener, hoy, onCambio, onClose }: Props) {
  const toast = useToast();
  const [monto, setMonto] = useState('');
  const [dia, setDia] = useState(hoy);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Quitar va en dos toques: el primero pregunta, el segundo quita. */
  const [porQuitar, setPorQuitar] = useState<string | null>(null);
  const [quitando, setQuitando] = useState<string | null>(null);

  const valor = parseMoney(monto);
  const listo = valor !== null && dia !== '' && dia <= hoy && !guardando;

  async function guardar(e?: React.FormEvent) {
    e?.preventDefault();
    if (!listo || valor === null) return;
    setGuardando(true);
    setError(null);
    try {
      const res = await fetch('/api/finance/ahorro/saldos', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto: valor, dia }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? 'No se pudo guardar');
      }
      toast.show(`Guardado: ${fmtMoneyFine(valor)} el ${fechaCorta(dia, hoy)}`, 'success');
      onCambio();
      onClose();
    } catch (err) {
      const motivo = err instanceof Error ? err.message : 'No se pudo guardar';
      setError(motivo);
      toast.show(`No se guardó: ${motivo}`, 'error');
    } finally {
      setGuardando(false);
    }
  }

  async function quitar(s: SaldoReal) {
    if (porQuitar !== s.id) {
      setPorQuitar(s.id);
      return;
    }
    setQuitando(s.id);
    try {
      const res = await fetch(`/api/finance/ahorro/saldos/${s.id}`, { method: 'DELETE', credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast.show(`Quitado el saldo del ${fechaCorta(s.dia, hoy)}`, 'success');
      setPorQuitar(null);
      onCambio();
    } catch {
      toast.show('No se pudo quitar. Prueba otra vez', 'error');
    } finally {
      setQuitando(null);
    }
  }

  const cuadreDe = (s: SaldoReal) => cuadres.find((c) => c.hasta === s.dia) ?? null;

  return (
    <ModalShell
      title="¿Cuánto tienes ahorrado?"
      emoji="🏦"
      subtitle="Lo que hay en tus cuentas y en efectivo"
      onClose={onClose}
      footer={
        <button
          type="submit"
          form="saldo-ahorro"
          disabled={!listo}
          className={`w-full rounded-2xl py-3 text-sm font-bold disabled:opacity-50 ${BTN_PRIMARY}`}
        >
          {guardando ? 'Guardando…' : 'Guardar'}
        </button>
      }
    >
      <form id="saldo-ahorro" onSubmit={(e) => void guardar(e)} className="space-y-3">
        <div className="relative">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-lg font-black text-slate-400">$</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-label="Cuánto tienes"
            placeholder="0.00"
            value={monto}
            onChange={(e) => setMonto(e.target.value)}
            className="w-full rounded-2xl border border-sky-200 bg-[var(--surface-2)] py-3 pl-9 pr-4 text-2xl font-black tabular-nums text-black placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-300"
          />
        </div>
        <label className={`flex items-center justify-between gap-3 text-xs font-bold ${LABEL}`}>
          Fecha
          <input
            type="date"
            value={dia}
            max={hoy}
            onChange={(e) => setDia(e.target.value)}
            className="rounded-xl border border-sky-200 bg-[var(--surface-2)] px-3 py-1.5 text-sm font-semibold text-slate-800"
          />
        </label>
        {deberiasTener !== null && (
          <p className={`text-xs ${LABEL}`}>
            La app calcula que tienes <span className={`font-black ${NUM}`}>{conSigno(deberiasTener)}</span>
          </p>
        )}
        {error && <p className="text-xs font-semibold text-slate-800" role="alert">{error}</p>}
      </form>

      {recientes.length > 0 && (
        <section aria-label="Tus saldos" className="mt-5">
          <h3 className={`text-xs font-black ${LABEL}`}>Tus saldos</h3>
          <ul className="mt-1 divide-y divide-sky-100">
            {[...recientes].reverse().map((s) => {
              const cuadre = cuadreDe(s);
              const frase = cuadre ? fraseDelCuadre(cuadre, hoy) : null;
              const preguntando = porQuitar === s.id;
              return (
                <li key={s.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-800">
                      {fechaCorta(s.dia, hoy)} · <span className="tabular-nums">{fmtMoney(s.monto)}</span>
                    </p>
                    {frase && (
                      <p className="text-[11px] text-slate-500">
                        <span aria-hidden="true"><Icono e={frase.emoji} className="h-4 w-4" /></span> {frase.texto}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={quitando === s.id}
                    onClick={() => void quitar(s)}
                    onBlur={() => setPorQuitar((actual) => (actual === s.id ? null : actual))}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition disabled:opacity-60 ${
                      preguntando ? 'bg-slate-800 text-white' : 'bg-[var(--surface-2)] text-slate-500 border border-sky-200'
                    }`}
                  >
                    {preguntando ? '¿Quitar?' : 'Quitar'}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </ModalShell>
  );
}
