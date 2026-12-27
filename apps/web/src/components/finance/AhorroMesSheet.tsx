'use client';

import Icono from '@/components/ui/Icono';
import { useEffect, useState } from 'react';
import type { MesDeAhorro, TicketDelMes, TipoDeSalida } from '@/lib/ahorro';
import { expenseKindMeta } from '@/lib/expense-kind';
import { useToast } from '@/components/ui/Toast';
import ModalShell from './ModalShell';
import { LABEL, NUM, fmtMoney, fmtMoneyFine } from './finance-ui';
import { fechaCorta, tituloDelMes } from './ahorro-ui';

/** Las mismas etiquetas y emojis que «Tu mes», para que se reconozcan. */
export const FILAS_DE_SALIDA: readonly { tipo: TipoDeSalida; emoji: string; label: string }[] = [
  { tipo: 'super', emoji: '🛒', label: 'Súper' },
  { tipo: 'fuera', emoji: '🍔', label: 'Fuera del súper' },
  { tipo: 'recibo', emoji: '📄', label: 'Recibos' },
  { tipo: 'tarjeta', emoji: '💳', label: 'Abonos a tarjetas' },
];

interface Props {
  readonly mes: MesDeAhorro;
  readonly hoy: string;
  /** Algo cambió (un ticket marcado): el Plan se relee para mover las cifras. */
  readonly onCambio: () => void;
  readonly onClose: () => void;
}

/**
 * Un mes del ahorro: lo que entró, lo que salió y sus tickets.
 *
 * Los tickets están aquí para marcar con 💳 los pagados con tarjeta. Es la
 * única forma de arreglar los de antes de existir la marca, y lo que el
 * cuadre pide cuando dice «tienes más de lo que la app vio».
 */
export default function AhorroMesSheet({ mes, hoy, onCambio, onClose }: Props) {
  const toast = useToast();
  const [tickets, setTickets] = useState<TicketDelMes[] | null>(null);
  const [fallo, setFallo] = useState(false);
  const [guardando, setGuardando] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const ctrl = new AbortController();
    setTickets(null);
    setFallo(false);
    fetch(`/api/finance/ahorro/mes?mes=${mes.mes}`, { credentials: 'include', signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { tickets?: TicketDelMes[] };
        setTickets(body.tickets ?? []);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFallo(true);
      });
    return () => ctrl.abort();
  }, [mes.mes]);

  const marcar = (id: string, conTarjeta: boolean) =>
    setTickets((lista) => lista?.map((t) => (t.id === id ? { ...t, conTarjeta } : t)) ?? lista);

  async function cambiarTarjeta(t: TicketDelMes) {
    const nuevo = !t.conTarjeta;
    // Se ve al instante; si el servidor dice que no, vuelve como estaba.
    marcar(t.id, nuevo);
    setGuardando((s) => new Set(s).add(t.id));
    try {
      const res = await fetch(`/api/shopping-trips/${t.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paidWithCredit: nuevo }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast.show(`Guardado: ${t.tienda} ${nuevo ? 'con tarjeta' : 'de la cuenta'}`, 'success');
      onCambio();
    } catch {
      marcar(t.id, !nuevo);
      toast.show(`No se guardó ${t.tienda}. Prueba otra vez`, 'error');
    } finally {
      setGuardando((s) => {
        const sin = new Set(s);
        sin.delete(t.id);
        return sin;
      });
    }
  }

  const fijo = Math.max(0, mes.entro - mes.sueltos);
  const subtitulo = mes.quedo >= 0
    ? `${mes.enCurso ? 'Por ahora te quedan' : 'Te quedaron'} ${fmtMoney(mes.quedo)}`
    : `${mes.enCurso ? 'Por ahora sale' : 'Salió'} ${fmtMoney(-mes.quedo)} más de lo que entró`;

  return (
    <ModalShell title={tituloDelMes(mes.mes)} emoji="🐷" subtitle={subtitulo} onClose={onClose}>
      <div className="space-y-5">
        <section aria-label="Entró">
          <div className="flex items-baseline justify-between">
            <h3 className={`text-xs font-black ${LABEL}`}>Entró</h3>
            <span className={`text-base font-black tabular-nums ${NUM}`}>{fmtMoney(mes.entro)}</span>
          </div>
          {mes.sueltos >= 0.5 && fijo >= 0.5 && (
            <ul className={`mt-1 space-y-0.5 text-xs ${LABEL}`}>
              <li className="flex justify-between"><span>Cheques y pagos sueltos</span><span className="tabular-nums">{fmtMoney(mes.sueltos)}</span></li>
              <li className="flex justify-between"><span>Ingreso fijo</span><span className="tabular-nums">{fmtMoney(fijo)}</span></li>
            </ul>
          )}
        </section>

        <section aria-label="Salió">
          <div className="flex items-baseline justify-between">
            <h3 className={`text-xs font-black ${LABEL}`}>Salió</h3>
            <span className={`text-base font-black tabular-nums ${NUM}`}>{fmtMoney(mes.salioTotal)}</span>
          </div>
          <ul className="mt-1 space-y-0.5">
            {FILAS_DE_SALIDA.map((f) => (
              <li key={f.tipo} className={`flex justify-between text-xs ${LABEL}`}>
                <span><span aria-hidden="true"><Icono e={f.emoji} className="h-4 w-4" /></span> {f.label}</span>
                <span className="tabular-nums">{fmtMoney(mes.salio[f.tipo])}</span>
              </li>
            ))}
          </ul>
          {/* Lo pagado con tarjeta sale al abonarla: se enseña, apagado y
              fuera de la suma, para que el total no parezca equivocado. */}
          {mes.conTarjeta >= 0.5 && (
            <p className="mt-1 flex justify-between text-xs text-slate-400">
              <span><span aria-hidden="true"><Icono e="💳" className="h-4 w-4" /></span> Tickets con tarjeta, aparte</span>
              <span className="tabular-nums">{fmtMoney(mes.conTarjeta)}</span>
            </p>
          )}
        </section>

        <section aria-label="Tickets del mes">
          {/* La etiqueta va encima de la columna de botones, como en una
              tabla: dice qué marca cada uno sin una frase que lo explique. */}
          <div className="flex items-baseline justify-between">
            <h3 className={`text-xs font-black ${LABEL}`}>Tickets</h3>
            <span className="text-[11px] font-bold text-slate-500">con tarjeta</span>
          </div>
          {fallo && (
            <p className="mt-2 text-xs font-semibold text-slate-700">No se pudieron cargar los tickets.</p>
          )}
          {!fallo && tickets === null && (
            <p className="mt-2 text-xs text-slate-500" aria-live="polite">Cargando…</p>
          )}
          {tickets !== null && tickets.length === 0 && (
            <p className="mt-2 text-xs text-slate-500">Este mes no hay tickets.</p>
          )}
          {tickets !== null && tickets.length > 0 && (
            <ul className="mt-2 divide-y divide-sky-100">
              {tickets.map((t) => {
                const tipo = expenseKindMeta(t.tipo);
                return (
                  <li key={t.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-slate-800">{t.tienda}</p>
                      <p className="text-[11px] text-slate-500">
                        {fechaCorta(t.dia, hoy)} · <span aria-hidden="true"><Icono e={tipo.emoji} className="h-4 w-4" /></span> {tipo.label}
                      </p>
                    </div>
                    <span className={`shrink-0 text-sm font-black tabular-nums ${NUM}`}>{fmtMoneyFine(t.total)}</span>
                    <button
                      type="button"
                      aria-pressed={t.conTarjeta}
                      aria-label={`Con tarjeta: ${t.tienda} ${fmtMoneyFine(t.total)}`}
                      disabled={guardando.has(t.id)}
                      onClick={() => void cambiarTarjeta(t)}
                      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition active:scale-95 disabled:opacity-60 ${
                        t.conTarjeta
                          ? 'bg-sky-600 text-white shadow-sm'
                          : 'border border-sky-200 bg-[var(--surface-2)] text-slate-400'
                      }`}
                    >
                      <Icono e="💳" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </ModalShell>
  );
}
