'use client';

import Icono from '@/components/ui/Icono';
import { useCallback, useState } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/solid';
import type { ResumenDeAhorro } from '@/lib/ahorro';
import { BTN_SOFT, CARD, LABEL, NUM, fmtMoney, fmtMoneyFine } from './finance-ui';
import { conSigno, desdeElMes, fechaCorta, fraseDelCuadre, mesCorto, nombreDelMes } from './ahorro-ui';
import AhorroMesSheet from './AhorroMesSheet';
import SaldoSheet from './SaldoSheet';

/** Meses que caben en la gráfica de un teléfono sin que las cifras se pisen. */
const BARRAS = 6;

interface Props {
  readonly ahorro: ResumenDeAhorro;
  /** Se está mirando solo lo personal (el interruptor del negocio, apagado). */
  readonly soloPersonal: boolean;
  /** Algo cambió desde aquí (un saldo, un ticket marcado): el Plan se relee. */
  readonly onCambio: () => void;
  readonly onAbrirIngresos: () => void;
}

/**
 * «Tu ahorro»: cuánto te quedó cada mes y cuánto deberías tener.
 *
 * Va justo debajo de «Tu mes»: aquel dice lo que queda libre ESTE mes; este
 * lleva la cuenta de un mes al siguiente, que es lo que el dueño pidió para
 * «llevar el control de mis ahorros». Las cuentas están en `lib/ahorro.ts`.
 */
export default function AhorroCard({ ahorro, soloPersonal, onCambio, onAbrirIngresos }: Props) {
  const [mesAbierto, setMesAbierto] = useState<string | null>(null);
  const [saldoAbierto, setSaldoAbierto] = useState(false);
  // Referencias estables: ModalShell rehace su efecto si `onClose` cambia, y
  // con una flecha nueva en cada render bloqueaba y soltaba el scroll sin fin.
  const cerrarMes = useCallback(() => setMesAbierto(null), []);
  const cerrarSaldo = useCallback(() => setSaldoAbierto(false), []);

  const { hoy, meses, saldo, deberiasTener } = ahorro;
  // El mes se busca en cada render: al marcar un ticket el Plan se relee, y la
  // hoja tiene que enseñar las cifras nuevas, no las del momento de abrirla.
  const mes = mesAbierto ? meses.find((m) => m.mes === mesAbierto) ?? null : null;
  const actual = meses.length > 0 && meses[meses.length - 1].enCurso ? meses[meses.length - 1] : null;
  // Solo meses cerrados: el que va por la mitad ya tiene su fila, y como barra
  // salía el más alto (todo el sueldo y medio mes de gastos) sin serlo.
  const visibles = meses.filter((m) => !m.enCurso).slice(-BARRAS);
  const tope = Math.max(1, ...visibles.map((m) => Math.abs(m.quedo)));
  const cuadre = ahorro.cuadres.length > 0 ? ahorro.cuadres[ahorro.cuadres.length - 1] : null;
  const frase = cuadre ? fraseDelCuadre(cuadre, hoy) : null;

  return (
    <section className={`rounded-3xl shadow-sm p-5 ${CARD}`} aria-labelledby="ahorro-titulo">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 id="ahorro-titulo" className={`text-sm font-black ${NUM}`}>Tu ahorro</h2>
        {ahorro.desde && (
          <span className="text-[11px] text-slate-500">
            {desdeElMes(ahorro.desde, hoy)}
            {soloPersonal ? ' · solo lo personal' : ''}
          </span>
        )}
      </div>

      <div className="rounded-2xl p-4 bg-linear-to-r from-sky-100 to-blue-100">
        {saldo && deberiasTener !== null ? (
          <>
            <p className={`text-[11px] font-bold ${LABEL}`}>Deberías tener</p>
            <p className={`text-2xl font-black tabular-nums ${NUM}`}>{conSigno(deberiasTener)}</p>
            <p className={`mt-1 text-[11px] ${LABEL}`}>
              Apuntaste {fmtMoneyFine(saldo.monto)} el {fechaCorta(saldo.dia, hoy)}
              {Math.abs(deberiasTener - saldo.monto) >= 0.5 && ` · desde entonces ${conSigno(deberiasTener - saldo.monto)}`}
            </p>
          </>
        ) : ahorro.desde ? (
          <>
            <p className={`text-[11px] font-bold ${LABEL}`}>
              {ahorro.acumulado >= 0 ? 'Deberías tener ahorrado' : 'Salió más de lo que entró'}
            </p>
            <p className={`text-2xl font-black tabular-nums ${NUM}`}>{fmtMoney(Math.abs(ahorro.acumulado))}</p>
            <p className={`mt-1 text-[11px] ${LABEL}`}>
              {ahorro.acumulado >= 0 ? 'Lo que te ha quedado' : 'De más'} {desdeElMes(ahorro.desde, hoy)}
            </p>
          </>
        ) : (
          // Sin ingresos no hay cuenta que hacer: la cifra espera y el botón
          // lleva a lo único que falta.
          <>
            <p className={`text-[11px] font-bold ${LABEL}`}>Deberías tener ahorrado</p>
            <p className={`text-2xl font-black ${NUM}`} aria-label="Sin calcular">—</p>
            <button
              type="button"
              onClick={onAbrirIngresos}
              className={`mt-3 rounded-full px-4 py-2 text-xs font-bold ${BTN_SOFT}`}
            >
              Apuntar lo que ganas
            </button>
          </>
        )}

        {frase && (
          <button
            type="button"
            onClick={() => setSaldoAbierto(true)}
            className="mt-3 flex w-full items-center gap-2 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-left"
          >
            <span aria-hidden="true"><Icono e={frase.emoji} className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1 text-xs font-bold text-slate-700">{frase.texto}</span>
            <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          </button>
        )}
      </div>

      {actual && (
        <button
          type="button"
          onClick={() => setMesAbierto(actual.mes)}
          className="mt-4 flex w-full items-center gap-3 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className={`block text-xs font-bold ${LABEL}`}>Este mes, por ahora</span>
            <span className="block text-[11px] text-slate-500 tabular-nums">
              entró {fmtMoney(actual.entro)} · salió {fmtMoney(actual.salioTotal)}
            </span>
          </span>
          <span className={`shrink-0 text-sm font-black tabular-nums ${NUM}`}>
            {actual.quedo >= 0 ? `te quedan ${fmtMoney(actual.quedo)}` : `faltan ${fmtMoney(-actual.quedo)}`}
          </span>
          <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        </button>
      )}

      {visibles.length >= 2 && (
        <div className="mt-4">
          <p className="mb-2 text-[11px] font-bold text-slate-500">Lo que quedó cada mes</p>
          {/* Altura en % contra un contenedor de altura fija y en `style`, como
              en HistorialMensual: contra una altura automática no se veían. */}
          <div className="flex items-end gap-1.5">
            {visibles.map((m) => {
              const alto = Math.max(6, (Math.abs(m.quedo) / tope) * 100);
              const color = m.quedo < 0 ? 'bg-slate-300' : 'bg-linear-to-t from-sky-400 to-sky-300';
              return (
                <button
                  key={m.mes}
                  type="button"
                  onClick={() => setMesAbierto(m.mes)}
                  aria-label={`${nombreDelMes(m.mes)}: ${m.quedo >= 0 ? 'quedaron' : 'faltaron'} ${fmtMoney(Math.abs(m.quedo))}`}
                  className="flex min-w-0 flex-1 flex-col items-center gap-1"
                >
                  <span className="flex h-16 w-full items-end">
                    <span
                      className={`block w-full rounded-t-md transition-[height] duration-700 ease-out ${color}`}
                      style={{ height: `${alto}%` }}
                    />
                  </span>
                  <span className="max-w-full truncate text-[11px] font-bold tabular-nums text-slate-500">{conSigno(m.quedo)}</span>
                  <span className="text-[11px] text-slate-400">{mesCorto(m.mes)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {ahorro.promedio !== null && (
        <p className={`mt-3 text-[11px] ${LABEL}`}>
          {ahorro.promedio >= 0
            ? `De media te quedan ${fmtMoney(ahorro.promedio)} al mes`
            : `De media sale ${fmtMoney(-ahorro.promedio)} al mes más de lo que entra`}
          {ahorro.tasa !== null && ahorro.tasa > 0 && ` · el ${Math.round(ahorro.tasa * 100)} % de lo que entra`}
        </p>
      )}

      {(ahorro.desde || saldo) && (
        <button
          type="button"
          onClick={() => setSaldoAbierto(true)}
          className={`mt-4 w-full rounded-2xl py-3 text-sm font-bold ${BTN_SOFT}`}
        >
          {saldo ? 'Apuntar lo que tienes hoy' : '¿Cuánto tienes ahorrado hoy?'}
        </button>
      )}

      {mes && <AhorroMesSheet mes={mes} hoy={hoy} onCambio={onCambio} onClose={cerrarMes} />}
      {saldoAbierto && (
        <SaldoSheet
          recientes={ahorro.recientes}
          cuadres={ahorro.cuadres}
          deberiasTener={deberiasTener}
          hoy={hoy}
          onCambio={onCambio}
          onClose={cerrarSaldo}
        />
      )}
    </section>
  );
}
