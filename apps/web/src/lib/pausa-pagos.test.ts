import { describe, expect, it } from 'vitest';
import { cobroEnPausa, estaPausado, pausadoDesde, pausasDe, pausasDeFila, pausasGuardadas } from './pausa-pagos';

/**
 * La pausa de un recibo: cómo se leen sus fechas de la base y qué cobros caen
 * dentro. Lo que eso cambia en los atrasos lo prueba
 * payment-aggregates.pausa.test.ts.
 */

const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
/** El final del día de cobro, como lo calcula finDelCobro. */
const finDe = (y: number, m: number, d: number) => new Date(y, m - 1, d, 23, 59, 59, 999);

describe('pausadoDesde — la pausa en curso', () => {
  it('sin pausa, o con algo que no es una fecha, el recibo cuenta', () => {
    expect(pausadoDesde(null)).toBeNull();
    expect(pausadoDesde(undefined)).toBeNull();
    expect(pausadoDesde('')).toBeNull();
    expect(pausadoDesde('mañana')).toBeNull();
    expect(pausadoDesde(42)).toBeNull();
  });

  it('una fecha de la base sale como texto ISO', () => {
    expect(pausadoDesde(new Date('2026-12-12T15:04:05.000Z'))).toBe('2026-12-12T15:04:05.000Z');
    expect(pausadoDesde('2026-12-12T15:04:05.123456+00:00')).toBe('2026-12-12T15:04:05.123Z');
  });
});

describe('pausasGuardadas — las pausas terminadas', () => {
  it('lee el JSONB ya parseado, con el formato de fecha de Postgres', () => {
    expect(pausasGuardadas([{ desde: '2026-10-20T14:00:00.123456+00:00', hasta: '2026-12-15T09:30:00+00:00' }])).toEqual([
      { desde: '2026-10-20T14:00:00.123Z', hasta: '2026-12-15T09:30:00.000Z' },
    ]);
  });

  it('lee también el JSON como texto', () => {
    expect(pausasGuardadas('[{"desde":"2026-10-20T14:00:00Z","hasta":"2026-12-15T09:30:00Z"}]')).toHaveLength(1);
  });

  it('nada que leer, o algo roto, no tumba la lista: no hay pausas', () => {
    expect(pausasGuardadas(null)).toEqual([]);
    expect(pausasGuardadas(undefined)).toEqual([]);
    expect(pausasGuardadas('no es json')).toEqual([]);
    expect(pausasGuardadas({ desde: '2026-10-20T14:00:00Z' })).toEqual([]);
  });

  it('un tramo sin final, al revés o que no es un objeto se ignora y los demás quedan', () => {
    const buena = { desde: '2026-03-01T12:00:00Z', hasta: '2026-04-01T12:00:00Z' };
    expect(
      pausasGuardadas([
        { desde: '2026-10-20T14:00:00Z' },
        { desde: '2026-12-15T09:30:00Z', hasta: '2026-10-20T14:00:00Z' },
        'pausa',
        null,
        buena,
      ]),
    ).toEqual([{ desde: '2026-03-01T12:00:00.000Z', hasta: '2026-04-01T12:00:00.000Z' }]);
  });
});

describe('pausasDe — todas las pausas del recibo', () => {
  it('las terminadas y, al final, la que sigue abierta', () => {
    const pausas = pausasDe({
      pausas: [{ desde: '2026-03-01T12:00:00.000Z', hasta: '2026-04-01T12:00:00.000Z' }],
      pausedAt: '2026-11-20T12:00:00.000Z',
    });
    expect(pausas).toHaveLength(2);
    expect(pausas[0].hasta?.toISOString()).toBe('2026-04-01T12:00:00.000Z');
    expect(pausas[1]).toEqual({ desde: new Date('2026-11-20T12:00:00.000Z'), hasta: null });
  });

  it('un recibo de antes de que hubiera pausas no tiene ninguna', () => {
    expect(pausasDe({})).toEqual([]);
    expect(pausasDeFila({})).toEqual([]);
  });

  it('desde una fila de la base: paused_at y pausas', () => {
    const pausas = pausasDeFila({
      paused_at: new Date('2026-11-20T12:00:00.000Z'),
      pausas: [{ desde: '2026-03-01T12:00:00Z', hasta: '2026-04-01T12:00:00Z' }],
    });
    expect(pausas.map((p) => p.hasta === null)).toEqual([false, true]);
  });
});

describe('cobroEnPausa — qué cobros caen dentro', () => {
  const marzo = [{ desde: local(2026, 3, 10, 9), hasta: local(2026, 4, 20, 9) }];

  it('un cobro entre que se pausó y que se reanudó no se cobra', () => {
    expect(cobroEnPausa(finDe(2026, 3, 15), marzo)).toBe(true);
    expect(cobroEnPausa(finDe(2026, 4, 15), marzo)).toBe(true);
  });

  it('lo que vencía antes de pausar se sigue debiendo; lo de después de reanudar, también', () => {
    expect(cobroEnPausa(finDe(2026, 3, 5), marzo)).toBe(false);
    expect(cobroEnPausa(finDe(2026, 4, 25), marzo)).toBe(false);
  });

  it('pausar el mismo día del cobro lo deja fuera; reanudar ese día lo vuelve a contar', () => {
    // Pausado el 10 a las 9:00: el cobro del 10 (final del día) cae dentro.
    expect(cobroEnPausa(finDe(2026, 3, 10), marzo)).toBe(true);
    // Reanudado el 20 a las 9:00: el cobro del 20 vence después, cuenta.
    expect(cobroEnPausa(finDe(2026, 4, 20), marzo)).toBe(false);
  });

  it('una pausa abierta deja fuera todo lo que viene', () => {
    const abierta = [{ desde: local(2026, 11, 20), hasta: null }];
    expect(cobroEnPausa(finDe(2026, 11, 15), abierta)).toBe(false);
    expect(cobroEnPausa(finDe(2026, 12, 15), abierta)).toBe(true);
    expect(cobroEnPausa(finDe(2027, 6, 15), abierta)).toBe(true);
  });

  it('sin pausas, todo cobro cuenta', () => {
    expect(cobroEnPausa(finDe(2026, 3, 15), [])).toBe(false);
  });
});

describe('estaPausado', () => {
  it('solo con una fecha de pausa', () => {
    expect(estaPausado({ pausedAt: '2026-11-20T12:00:00.000Z' })).toBe(true);
    expect(estaPausado({ pausedAt: null })).toBe(false);
    expect(estaPausado({})).toBe(false);
  });
});
