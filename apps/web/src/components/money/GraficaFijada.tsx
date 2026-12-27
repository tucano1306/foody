'use client';

import { useMemo } from 'react';
import { fmtMoney } from '@/components/finance/finance-ui';
import { fechaCorta, nombreDelMes } from '@/components/finance/ahorro-ui';
import type { Grafica } from '@/lib/dinero';
import { calcular, type Movimiento } from '@/lib/dinero-movimientos';
import { Barras } from './piezas';

/** Dibuja la receta con lo apuntado hasta hoy: igual en el chat que en la página. */
export default function GraficaFijada({ g, movimientos, hoy }: { readonly g: Grafica; readonly movimientos: readonly Movimiento[]; readonly hoy: string }) {
  const puntos = useMemo(() => calcular(g, movimientos, hoy), [g, movimientos, hoy]);
  const total = puntos.reduce((n, p) => n + p.valor, 0);
  if (total <= 0) return <p className="text-sm text-slate-600">No hay nada apuntado para esta gráfica.</p>;
  const nombre = (e: string) => (g.por === 'mes' ? nombreDelMes(e) : g.por === 'semana' ? `Semana del ${fechaCorta(e, hoy)}` : e);
  return (
    <>
      <p className="text-2xl font-black tabular-nums text-black">{fmtMoney(total)}</p>
      <p className="mb-3 text-xs text-slate-600">
        {g.por === 'semana' ? `en ${puntos.length} semanas` : g.meses === 1 ? 'este mes' : `en ${g.meses} meses, contando este`}
      </p>
      <Barras filas={puntos.map((p) => ({ clave: p.etiqueta, nombre: nombre(p.etiqueta), valor: p.valor, texto: fmtMoney(p.valor) }))} />
    </>
  );
}
