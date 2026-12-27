'use client';

import Icono from '@/components/ui/Icono';
import { useMemo, useState } from 'react';
import { BTN_SOFT, fmtMoney, fmtMoneyFine } from '@/components/finance/finance-ui';
import { conSigno, fechaCorta, mesCorto, nombreDelMes } from '@/components/finance/ahorro-ui';
import type { DineroPayload } from '@/lib/dinero-data';
import {
  CATEGORIAS_CON_TOPE,
  TIPOS_DE_CUENTA,
  USO_SANO,
  categoria,
  celdaCsv,
  diasEntre,
  dineroAMano,
  fondoDeEmergencia,
  gastoPorCategoria,
  gastoPorMes,
  pensarGasto,
  resumenDelAnio,
  sePuedeRecortar,
  subidas,
  usoDelCredito,
  type Ambito,
  type Cuenta,
} from '@/lib/dinero';
import { parseMoney } from '@/lib/money-input';
import type { Filtro } from '@/lib/dinero-movimientos';
import Calendario from './Calendario';
import { Barra, Bloque, Dato, Fila } from './piezas';

interface P {
  readonly d: DineroPayload;
}

const pct = (n: number) => `${Math.round(n * 100)} %`;
/** Un saldo a mano de hace más de un mes ya no dice lo que hay. */
const DIAS_FRESCO = 30;

export function Cuentas({ d, onAbrir }: P & { readonly onAbrir: (c: Cuenta | null) => void }) {
  return (
    <Bloque id="cuentas" href="/debts" irA="Deudas">
      <ul className="divide-y divide-[var(--line)]">
        {d.cuentas.map((c) => {
          const dias = diasEntre(c.actualizada, d.hoy);
          return (
            <Fila
              key={c.id}
              emoji={TIPOS_DE_CUENTA.find((t) => t.id === c.tipo)?.emoji}
              titulo={c.nombre}
              detalle={dias === 0 ? 'Al día hoy' : dias > DIAS_FRESCO ? `Ponla al día: es del ${fechaCorta(c.actualizada, d.hoy)}` : `Del ${fechaCorta(c.actualizada, d.hoy)}`}
              valor={fmtMoneyFine(c.saldo)}
              onClick={() => onAbrir(c)}
            />
          );
        })}
        {d.tarjetas.filter((t) => t.saldo > 0).map((t) => (
          <Fila
            key={t.id}
            emoji={t.esTarjeta ? '💳' : '📄'}
            titulo={t.nombre}
            detalle={t.limite ? `Te quedan ${fmtMoney(Math.max(0, t.limite - t.saldo))} de línea` : undefined}
            valor={`−${fmtMoneyFine(t.saldo)}`}
          />
        ))}
      </ul>
      <button type="button" onClick={() => onAbrir(null)} className={`mt-3 w-full rounded-2xl py-3 text-sm font-bold ${BTN_SOFT}`}>
        ＋ Añadir una cuenta
      </button>
    </Bloque>
  );
}

export function Gasto({ d, onVer }: P & { readonly onVer: (titulo: string, f: Filtro) => void }) {
  const actual = d.hoy.slice(0, 7);
  const [mes, setMes] = useState(actual);
  const [ambito, setAmbito] = useState<Ambito>('todo');
  const conNegocio = d.gastos.some((g) => g.negocio > 0);
  const meses = useMemo(() => gastoPorMes(d.gastos, actual, 6, ambito), [d.gastos, actual, ambito]);
  const lineas = useMemo(() => gastoPorCategoria(d.gastos, mes, ambito), [d.gastos, mes, ambito]);
  const total = meses.find((m) => m.mes === mes)?.total ?? 0;
  const tope = Math.max(1, ...meses.map((m) => m.total));

  return (
    <Bloque id="gasto" href="/shopping-trips" irA="Compras">
      <p className="text-3xl font-black tabular-nums text-black">{fmtMoney(total)}</p>
      <p className="text-xs text-slate-600">{mes === actual ? 'este mes, por ahora' : `en ${nombreDelMes(mes)}`}</p>

      <div className="mt-4 flex items-end gap-0.5" role="group" aria-label="Gasto por mes">
        {meses.map((m) => (
          <button
            key={m.mes}
            type="button"
            aria-pressed={m.mes === mes}
            aria-label={`${nombreDelMes(m.mes)}: ${fmtMoney(m.total)}`}
            title={fmtMoney(m.total)}
            onClick={() => setMes(m.mes)}
            className="flex min-w-0 flex-1 flex-col items-center gap-1"
          >
            <span className="flex h-20 w-full items-end justify-center">
              <span
                className={`block w-6 rounded-t ${m.mes === mes ? 'bg-[var(--accent)]' : 'bg-[var(--line-strong)]'}`}
                style={{ height: `${m.total > 0 ? Math.max(4, (m.total / tope) * 100) : 0}%` }}
              />
            </span>
            <span className={`text-[11px] ${m.mes === mes ? 'font-black text-black' : 'text-slate-600'}`}>{mesCorto(m.mes)}</span>
          </button>
        ))}
      </div>

      {conNegocio && (
        <div className="mt-4 grid grid-cols-2 gap-1 rounded-full bg-[var(--surface-2)] p-1">
          {([['todo', 'Todo'], ['personal', 'Sin el negocio']] as const).map(([id, nombre]) => (
            <button key={id} type="button" aria-pressed={ambito === id} onClick={() => setAmbito(id)} className={`rounded-full py-2 text-xs font-bold ${ambito === id ? 'bg-[var(--ink)] text-[var(--surface)]' : 'text-slate-600'}`}>
              {nombre}
            </button>
          ))}
        </div>
      )}

      <ul className="mt-4 space-y-3.5">
        {lineas.map((l) => {
          const c = categoria(l.categoria);
          return (
            <li key={l.categoria}>
              <button type="button" onClick={() => onVer(`${c.nombre} en ${nombreDelMes(mes)}`, { tipo: 'gasto', mes, categoria: l.categoria })} className="block w-full text-left">
                <span className="mb-1.5 flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2.5 text-sm font-bold text-black"><Icono e={c.emoji} /> {c.nombre}</span>
                  <span className="shrink-0 text-sm font-black tabular-nums text-black">{fmtMoneyFine(l.total)} <span aria-hidden="true" className="font-medium text-slate-400">›</span></span>
                </span>
                <Barra parte={l.parte} />
                <span className="mt-1 block text-[11px] text-slate-600">{pct(l.parte)} · el mes anterior {fmtMoney(l.anterior)}</span>
              </button>
            </li>
          );
        })}
        {lineas.length === 0 && <li className="text-sm text-slate-600">Sin gastos apuntados.</li>}
      </ul>
      {d.movimientos.length > 0 && (
        <button type="button" onClick={() => onVer('Todos los movimientos', {})} className={`mt-4 w-full rounded-2xl py-3 text-sm font-bold ${BTN_SOFT}`}>
          Buscar un movimiento
        </button>
      )}
    </Bloque>
  );
}

export function Recurrentes({ d }: P) {
  const total = d.recurrentes.reduce((n, r) => n + r.mensual, 0);
  const subieron = new Map(subidas(d.recurrentes).map((s) => [s.id, s]));
  // Lo que se puede negociar o cancelar va primero: es a lo que se viene aquí.
  const orden = [...d.recurrentes].sort((a, b) => Number(sePuedeRecortar(b.categoria)) - Number(sePuedeRecortar(a.categoria)) || b.mensual - a.mensual);
  const recortable = orden.filter((r) => sePuedeRecortar(r.categoria));
  const fila = (r: (typeof orden)[number]) => {
    const s = subieron.get(r.id);
    return (
      <Fila
        key={r.id}
        emoji={categoria(`recibo:${r.categoria}`).emoji}
        titulo={r.nombre}
        detalle={s ? `Subió de ${fmtMoneyFine(s.antes)} a ${fmtMoneyFine(s.ahora)}` : undefined}
        valor={fmtMoneyFine(r.mensual)}
        nota={`${fmtMoney(r.mensual * 12)} al año`}
      />
    );
  };
  return (
    <Bloque id="recurrentes" href="/payments" irA="Pagos">
      <div className="grid grid-cols-2 gap-2">
        <Dato etiqueta="Al mes" valor={fmtMoney(total)} />
        <Dato etiqueta="Al año" valor={fmtMoney(total * 12)} />
      </div>
      {recortable.length > 0 && (
        <>
          <h3 className="mt-4 text-xs font-bold text-slate-600">Puedes negociar o cancelar</h3>
          <ul className="divide-y divide-[var(--line)]">{recortable.map(fila)}</ul>
        </>
      )}
      {orden.length > recortable.length && (
        <details className="mt-3">
          <summary className="cursor-pointer py-2 text-xs font-bold text-slate-600">Los demás ({orden.length - recortable.length})</summary>
          <ul className="divide-y divide-[var(--line)]">{orden.slice(recortable.length).map(fila)}</ul>
        </details>
      )}
      {orden.length === 0 && <p className="mt-3 text-sm text-slate-600">Aún no hay recibos apuntados.</p>}
    </Bloque>
  );
}

export function LoQueViene({ d }: P) {
  const total = d.vencimientos.reduce((n, v) => n + v.monto, 0);
  return (
    <Bloque id="recibos" href="/payments" irA="Pagos">
      {d.vencimientos.length === 0 ? (
        <p className="text-sm text-slate-600">Nada por pagar en 30 días.</p>
      ) : (
        <>
          <p className="text-3xl font-black tabular-nums text-black">{fmtMoney(total)}</p>
          <p className="mb-2 text-xs text-slate-600">en los próximos 30 días</p>
          <Calendario hoy={d.hoy} vencimientos={d.vencimientos} />
          <ul className="divide-y divide-[var(--line)]">
            {d.vencimientos.map((v) => {
              const dias = diasEntre(d.hoy, v.dia);
              const cuando = v.atrasado ? 'Atrasado' : dias === 0 ? 'Hoy' : dias === 1 ? 'Mañana' : fechaCorta(v.dia, d.hoy);
              return (
                <Fila
                  key={v.id}
                  emoji={v.tipo === 'tarjeta' ? '💳' : v.atrasado ? '⏰' : '🧾'}
                  titulo={v.nombre}
                  detalle={`${cuando}${v.tipo === 'tarjeta' ? ' · pago mínimo' : ''}`}
                  valor={`${v.estimado ? '~' : ''}${fmtMoneyFine(v.monto)}`}
                />
              );
            })}
          </ul>
        </>
      )}
    </Bloque>
  );
}

export function Presupuesto({ d, onEditar }: P & { readonly onEditar: () => void }) {
  const gastado = new Map(gastoPorCategoria(d.gastos, d.hoy.slice(0, 7)).map((l) => [l.categoria, l.total]));
  const filas = [
    ...(d.topeDelSuper > 0 ? [{ id: 'grocery', tope: d.topeDelSuper }] : []),
    ...CATEGORIAS_CON_TOPE.filter((c) => d.topes[c]).map((c) => ({ id: c as string, tope: d.topes[c] })),
  ];
  return (
    <Bloque id="presupuesto" href="/budget" irA="El del súper">
      <ul className="space-y-3.5">
        {filas.map((f) => {
          const c = categoria(f.id);
          const van = gastado.get(f.id) ?? 0;
          return (
            <li key={f.id}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="flex items-center gap-2.5 text-sm font-bold text-black"><Icono e={c.emoji} /> {c.nombre}</span>
                <span className="text-sm font-black tabular-nums text-black">{fmtMoney(van)} <span className="font-medium text-slate-600">de {fmtMoney(f.tope)}</span></span>
              </div>
              <Barra parte={van / f.tope} pasada={van > f.tope} />
              <p className="mt-1 text-[11px] text-slate-600">{van > f.tope ? `Te pasaste ${fmtMoney(van - f.tope)}` : `Quedan ${fmtMoney(f.tope - van)}`}</p>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={onEditar} className={`w-full rounded-2xl py-3 text-sm font-bold ${BTN_SOFT} ${filas.length ? 'mt-4' : ''}`}>
        {Object.keys(d.topes).length > 0 ? 'Cambiar los topes' : 'Poner un tope al mes'}
      </button>
    </Bloque>
  );
}

const VEREDICTO = {
  cabe: 'Cabe',
  justo: 'Cabe, pero vas justo',
  no_cabe: 'Hoy no alcanza',
} as const;

export function GastoGrande({ d }: P) {
  const [texto, setTexto] = useState('');
  const [meses, setMeses] = useState(6);
  const monto = parseMoney(texto) ?? 0;
  // Sin cuentas aquí, el último saldo del ahorro. Sin ninguno, no se opina.
  const aMano = d.cuentas.length > 0 ? dineroAMano(d.cuentas) : d.ultimoSaldo?.monto ?? null;
  const comprometido = d.vencimientos.reduce((n, v) => n + v.monto, 0);
  // La más barata de las que tienen línea de sobra: la que de verdad se usaría.
  const tasas = d.tarjetas.filter((t) => t.esTarjeta && t.apr > 0).map((t) => t.apr);
  const r = pensarGasto({ monto, meses, aMano: aMano ?? 0, comprometido, gastoDelMes: d.esencialAlMes, apr: tasas.length ? Math.min(...tasas) : 0 });

  return (
    <Bloque id="gasto_grande">
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="$ ¿Cuánto cuesta?"
        aria-label="Cuánto cuesta"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        className="w-full rounded-2xl border border-sky-200 bg-[var(--surface-2)] px-4 py-3 text-xl font-black tabular-nums text-black placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-300"
      />
      {monto > 0 && (
        <div className="mt-4 space-y-3">
          {aMano === null ? (
            <p className="text-sm text-slate-700">Añade una cuenta para saber si te alcanza.</p>
          ) : (
            <div>
              <p className="text-lg font-black text-black">{VEREDICTO[r.veredicto]}</p>
              <p className="text-sm text-slate-700">
                Tienes {fmtMoney(aMano)} y en 30 días vencen {fmtMoney(comprometido)}. {r.queda >= 0 ? `Te quedarían ${fmtMoney(r.queda)}.` : `Te faltarían ${fmtMoney(-r.queda)}.`}
              </p>
            </div>
          )}
          <div className="grid grid-cols-3 gap-1 rounded-full bg-[var(--surface-2)] p-1" role="group" aria-label="En cuánto tiempo">
            {[3, 6, 12].map((m) => (
              <button key={m} type="button" aria-pressed={meses === m} onClick={() => setMeses(m)} className={`rounded-full py-2 text-xs font-bold ${meses === m ? 'bg-[var(--ink)] text-[var(--surface)]' : 'text-slate-600'}`}>
                {m} meses
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Dato etiqueta="Ahorrando, al mes" valor={fmtMoney(r.alMes)} />
            {tasas.length > 0 && <Dato etiqueta="Interés con tarjeta" valor={`+${fmtMoney(r.interesConTarjeta)}`} />}
          </div>
        </div>
      )}
    </Bloque>
  );
}

export function Emergencia({ d }: P) {
  const deAhorro = d.cuentas.filter((c) => c.tipo === 'ahorro').reduce((n, c) => n + c.saldo, 0);
  const deMetas = d.metas.filter((m) => m.tipo === 'emergency').reduce((n, m) => n + m.guardado, 0);
  // El mayor y no la suma: lo guardado para la meta suele estar en esa cuenta.
  const guardado = Math.max(deAhorro, deMetas);
  const f = fondoDeEmergencia(guardado, d.esencialAlMes);
  return (
    <Bloque id="emergencia" href="/plan" irA="Metas">
      {d.esencialAlMes <= 0 ? (
        <p className="text-sm text-slate-600">Apunta tus recibos para saber cuánto necesitas.</p>
      ) : (
        <>
          <p className="text-3xl font-black tabular-nums text-black">{f.meses} {f.meses === 1 ? 'mes' : 'meses'}</p>
          <p className="mb-3 text-xs text-slate-600">cubiertos con {fmtMoney(guardado)}. Un mes te cuesta {fmtMoney(d.esencialAlMes)}</p>
          <Barra parte={f.siguiente ? f.meses / f.siguiente : 1} />
          <p className="mt-2 text-sm font-bold text-slate-800">
            {f.siguiente ? `Faltan ${fmtMoney(f.faltan)} para ${f.siguiente === 1 ? 'un mes' : `${f.siguiente} meses`}` : 'Tienes seis meses o más'}
          </p>
        </>
      )}
    </Bloque>
  );
}

export function Metas({ d }: P) {
  const metas = d.metas.filter((m) => m.tipo !== 'emergency');
  return (
    <Bloque id="compra" href="/plan" irA={metas.length ? 'Metas' : 'Crear una meta'}>
      {metas.length === 0 && <p className="text-sm text-slate-600">Aún no tienes metas de ahorro.</p>}
      <ul className="space-y-3.5">
        {metas.map((m) => {
          const falta = Math.max(0, m.objetivo - m.guardado);
          const meses = m.fecha ? Math.max(1, Math.ceil(diasEntre(d.hoy, m.fecha) / 30.44)) : null;
          return (
            <li key={m.id}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="min-w-0 text-sm font-bold text-black">{m.nombre}</span>
                <span className="shrink-0 text-sm font-black tabular-nums text-black">{fmtMoney(m.guardado)} <span className="font-medium text-slate-600">de {fmtMoney(m.objetivo)}</span></span>
              </div>
              <Barra parte={m.objetivo > 0 ? m.guardado / m.objetivo : 0} />
              {meses && falta > 0 && <p className="mt-1 text-[11px] text-slate-600">{fmtMoney(falta / meses)} al mes para llegar a tiempo</p>}
            </li>
          );
        })}
      </ul>
    </Bloque>
  );
}

export function Deudas({ d }: P) {
  const orden = d.ordenDePago.map((id) => d.tarjetas.find((t) => t.id === id)).filter((t) => t !== undefined);
  return (
    <Bloque id="deudas" href="/debts" irA="Deudas">
      {orden.length === 0 ? (
        <p className="text-sm text-slate-600">No debes nada.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Dato etiqueta="Debes" valor={fmtMoney(d.debes)} />
            <Dato etiqueta="Interés al mes" valor={fmtMoneyFine(d.interesMes)} />
          </div>
          <h3 className="mt-4 text-xs font-bold text-slate-600">Paga los mínimos y pon lo que sobre en la primera</h3>
          <ol className="divide-y divide-[var(--line)]">
            {orden.map((t, i) => {
              const promo = [...t.promos].sort((a, b) => a.fin.localeCompare(b.fin))[0];
              return (
                <Fila
                  key={t.id}
                  emoji={String(i + 1)}
                  titulo={t.nombre}
                  detalle={
                    promo
                      ? `${fmtMoney(promo.saldo)} al 0 % hasta el ${fechaCorta(promo.fin, d.hoy)}; luego ~${fmtMoney(promo.interesMes)} al mes`
                      : `${t.apr} % anual`
                  }
                  valor={fmtMoney(t.saldo)}
                  nota={t.interesMes > 0 ? `${fmtMoneyFine(t.interesMes)} de interés` : 'sin interés hoy'}
                />
              );
            })}
          </ol>
        </>
      )}
    </Bloque>
  );
}

export function Ingresos({ d }: P) {
  const actual = d.meses.find((m) => m.mes === d.hoy.slice(0, 7));
  const entro = actual?.entro ?? 0;
  const falta = Math.max(0, d.esencialAlMes - entro);
  const tope = Math.max(1, ...d.meses.flatMap((m) => [m.entro, m.salio]));
  return (
    <Bloque id="ingresos" href="/plan" irA="Repartir un cheque">
      <p className="text-3xl font-black tabular-nums text-black">{fmtMoney(entro)}</p>
      <p className="text-xs text-slate-600">
        entró este mes. {d.esencialAlMes > 0 && (falta > 0 ? `Faltan ${fmtMoney(falta)} para cubrir lo básico.` : 'Ya cubre lo básico.')}
      </p>
      {d.meses.length > 1 && (
        <>
          <ul className="mt-4 space-y-3">
            {d.meses.map((m) => (
              <li key={m.mes} className="grid grid-cols-[2.25rem_1fr_auto] items-center gap-2.5">
                <span className="text-xs font-bold text-slate-600">{mesCorto(m.mes)}</span>
                <span className="space-y-0.5">
                  <span className="block h-2 rounded-r bg-[var(--accent)]" style={{ width: `${(m.entro / tope) * 100}%` }} title={`Entró ${fmtMoney(m.entro)}`} />
                  <span className="block h-2 rounded-r bg-[var(--line-strong)]" style={{ width: `${(m.salio / tope) * 100}%` }} title={`Salió ${fmtMoney(m.salio)}`} />
                </span>
                <span className="text-right text-xs font-black tabular-nums text-black">{conSigno(m.entro - m.salio)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 flex gap-4 text-[11px] font-semibold text-slate-600">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[var(--accent)]" /> Entró</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[var(--line-strong)]" /> Salió</span>
          </p>
        </>
      )}
    </Bloque>
  );
}

export function Credito({ d }: P) {
  const u = usoDelCredito(d.tarjetas);
  const atrasada = d.vencimientos.some((v) => v.tipo === 'tarjeta' && v.atrasado);
  return (
    <Bloque id="credito" href="/debts" irA="Deudas">
      {u.total && (
        <>
          <p className="text-3xl font-black tabular-nums text-black">{pct(u.total.uso)}</p>
          <p className="mb-3 text-xs text-slate-600">de tu línea en uso. Conviene estar por debajo del {pct(USO_SANO)}</p>
        </>
      )}
      <ul className="space-y-3.5">
        {u.porTarjeta.map((t) => (
          <li key={t.id}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <span className="text-sm font-bold text-black">{t.nombre}</span>
              <span className="text-sm font-black tabular-nums text-black">{pct(t.uso)}</span>
            </div>
            <Barra parte={t.uso} />
            {t.bajar > 0 && <p className="mt-1 text-[11px] text-slate-600">Baja {fmtMoney(t.bajar)} para llegar al {pct(USO_SANO)}</p>}
          </li>
        ))}
      </ul>
      {u.sinLimite.length > 0 && (
        <p className="mt-3 text-xs text-slate-600">Falta el límite de {u.sinLimite.join(' y ')}. Ponlo en Deudas para contarla.</p>
      )}
      <ul className="mt-4 space-y-2 text-sm text-slate-800">
        <li>{atrasada ? 'Tienes un mínimo atrasado: es lo que más daña tu crédito.' : 'Ningún mínimo atrasado. Pagar a tiempo es lo que más cuenta.'}</li>
        <li>El banco suele reportar tu saldo al cerrar el estado: pagar antes del cierre baja el uso.</li>
        <li>No cierres la tarjeta más vieja, aunque no la uses.</li>
      </ul>
    </Bloque>
  );
}

export function Impuestos({ d }: P) {
  const esteAnio = d.hoy.slice(0, 4);
  // Hasta abril se declara el año pasado: es el que se viene a mirar.
  const [anio, setAnio] = useState(Number(d.hoy.slice(5, 7)) <= 4 ? String(Number(esteAnio) - 1) : esteAnio);
  const r = resumenDelAnio(d.gastos, anio);
  const ingresos = d.ingresosDelAnio[anio] ?? [];
  const entro = ingresos.reduce((n, i) => n + i.total, 0);

  function descargar() {
    const filas = [
      ['Tipo', 'Concepto', 'Total', 'Del negocio'].map(celdaCsv),
      ...ingresos.map((i) => ['Ingreso', i.nombre, i.total, i.negocio].map(celdaCsv)),
      ...r.negocio.map((g) => ['Gasto del negocio', categoria(g.categoria).nombre, g.total, g.total].map(celdaCsv)),
    ];
    // El BOM hace que Excel lea bien los acentos.
    const url = URL.createObjectURL(new Blob([`\uFEFF${filas.map((f) => f.join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `impuestos-${anio}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Bloque id="impuestos">
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-full bg-[var(--surface-2)] p-1">
        {[String(Number(esteAnio) - 1), esteAnio].map((a) => (
          <button key={a} type="button" aria-pressed={anio === a} onClick={() => setAnio(a)} className={`rounded-full py-2 text-xs font-bold ${anio === a ? 'bg-[var(--ink)] text-[var(--surface)]' : 'text-slate-600'}`}>
            {a}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Dato etiqueta="Ingresos" valor={fmtMoney(entro)} />
        <Dato etiqueta="Gastos del negocio" valor={fmtMoney(r.totalNegocio)} />
      </div>
      <ul className="mt-2 divide-y divide-[var(--line)]">
        {ingresos.map((i) => <Fila key={i.nombre} emoji="💼" titulo={i.nombre} valor={fmtMoneyFine(i.total)} />)}
        {r.negocio.map((g) => <Fila key={g.categoria} emoji={categoria(g.categoria).emoji} titulo={categoria(g.categoria).nombre} detalle="Gasto del negocio" valor={`−${fmtMoneyFine(g.total)}`} />)}
      </ul>
      <button type="button" onClick={descargar} disabled={ingresos.length + r.negocio.length === 0} className={`mt-3 w-full rounded-2xl py-3 text-sm font-bold disabled:opacity-50 ${BTN_SOFT}`}>
        Descargar para tu contador
      </button>
      <p className="mt-2 text-[11px] text-slate-600">Solo lo apuntado en Foody. Qué se puede deducir lo dice tu contador.</p>
    </Bloque>
  );
}
