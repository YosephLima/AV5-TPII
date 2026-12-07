import { rotaSaude, type Verificacao } from '@cinebridge/comum';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Auditoria } from './auditoria';
import type { Governanca } from './Governanca';

export function construirApp(
  governanca: Pick<Governanca, 'desejado' | 'leituras' | 'ciclo'>,
  auditoria: Pick<Auditoria, 'ultimas'>,
  verificacoes: Record<string, Verificacao>,
  opcoes: FastifyServerOptions = {},
  instrumentar?: (app: FastifyInstance) => void,
) {
  const app = Fastify(opcoes);
  instrumentar?.(app);

  app.get('/health', rotaSaude(verificacoes));

  /** O estado desejado em vigor e as últimas leituras que as regras viram. */
  app.get('/estado', async () => ({ desejado: governanca.desejado, leituras: governanca.leituras ?? null }));

  app.get<{ Querystring: { limite?: number } }>(
    '/auditoria',
    { schema: { querystring: { type: 'object', properties: { limite: { type: 'integer', minimum: 1, maximum: 1000 } } } } },
    async (requisicao) => auditoria.ultimas(requisicao.query.limite ?? 100),
  );

  /** Roda um ciclo agora, sem esperar o intervalo (para a demonstração). */
  app.post('/ciclo', async () => ({ acoes: await governanca.ciclo() }));

  return app;
}
