// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { MUESTRA } from '@/components/money/muestra';

const contar = vi.fn(async () => 1);
vi.mock('@/lib/dinero-data', () => ({ contarPregunta: () => contar(), getDinero: async () => MUESTRA }));
const usuario = vi.fn();
vi.mock('@/lib/route-helpers', () => ({ getRouteUser: () => usuario(), unauthorized: () => new Response(null, { status: 401 }) }));

import { POST } from './route';

// Una API de Claude de mentira: se comprueba lo que se le manda y cómo se lee
// su respuesta de verdad (SSE), sin gastar ni salir a internet.
let servidor: Server;
let pedido: Record<string, unknown> = {};
let responder: { estado: number; cuerpo: string } = { estado: 200, cuerpo: '' };
const sse = (textos: string[], stop = 'end_turn') => [
  { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: null } },
  ...textos.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } },
  { type: 'message_stop' },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; }).on('end', () => {
      pedido = JSON.parse(b) as Record<string, unknown>;
      res.writeHead(responder.estado, { 'content-type': responder.estado === 200 ? 'text/event-stream' : 'application/json', 'x-should-retry': 'false' });
      res.end(responder.cuerpo);
    });
  });
  await new Promise<void>((r) => { servidor.listen(0, '127.0.0.1', r); });
  vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`);
});
afterAll(() => { servidor.close(); vi.unstubAllEnvs(); });
beforeEach(() => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'clave-de-prueba');
  usuario.mockResolvedValue({ userId: 'u1' });
  contar.mockResolvedValue(1);
});

const preguntar = (cuerpo: unknown) => POST(new Request('http://x/api/finance/chat', { method: 'POST', body: JSON.stringify(cuerpo) }) as unknown as NextRequest);
const HOLA = { mensajes: [{ de: 'yo', texto: '¿Cuánto debo?' }] };

describe('POST /api/finance/chat', () => {
  it('manda los datos en la parte que se guarda en caché y devuelve el texto', async () => {
    responder = { estado: 200, cuerpo: sse(['Debes ', '$4,900.']) };
    const res = await preguntar(HOLA);
    expect(await res.text()).toBe('Debes $4,900.');
    expect(pedido.messages).toEqual([{ role: 'user', content: '¿Cuánto debo?' }]);
    const system = pedido.system as { text: string; cache_control?: unknown }[];
    expect(system[1].text).toContain('Total que debe: $4900.00');
    expect(system[1].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('una negativa o un corte se dicen, no se callan', async () => {
    responder = { estado: 200, cuerpo: sse(['Va'], 'max_tokens') };
    expect(await (await preguntar(HOLA)).text()).toContain('se cortó');
    responder = { estado: 200, cuerpo: sse([], 'refusal') };
    expect(await (await preguntar(HOLA)).text()).toBe('Con eso no te puedo ayudar.');
  });

  it('un fallo de la clave o del saldo se explica en español', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = (type: string, message: string) => JSON.stringify({ type: 'error', error: { type, message } });
    responder = { estado: 401, cuerpo: error('authentication_error', 'invalid x-api-key') };
    expect(await (await preguntar(HOLA)).text()).toContain('clave de Claude no sirve');
    responder = { estado: 400, cuerpo: error('invalid_request_error', 'Your credit balance is too low') };
    expect(await (await preguntar(HOLA)).text()).toContain('sin saldo');
  });

  it('sin sesión, sin clave, sin pregunta o pasado el tope, no se llama a Claude', async () => {
    pedido = {};
    usuario.mockResolvedValueOnce(null);
    expect((await preguntar(HOLA)).status).toBe(401);
    expect((await preguntar({ mensajes: [] })).status).toBe(422);
    contar.mockResolvedValueOnce(11);
    expect((await preguntar(HOLA)).status).toBe(429);
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect((await preguntar(HOLA)).status).toBe(501);
    expect(pedido).toEqual({});
  });
});
