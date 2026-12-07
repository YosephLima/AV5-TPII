import type { FastifyInstance } from 'fastify';
import type { InstrumentacaoRecomendacao, Simulacao } from './InstrumentacaoRecomendacao';

/**
 * Rotas de operação, para a demonstração: simular lentidão nas estratégias (e ver a governança trocar de
 * estratégia) e consultar o que está em vigor.
 */
export function rotasAdmin(app: FastifyInstance, instrumentacao: InstrumentacaoRecomendacao, estado: () => unknown) {
  app.get('/admin/estado', async () => ({ simulacao: instrumentacao.simulacao, ...(estado() as object) }));

  app.post<{ Body: Partial<Simulacao> }>(
    '/admin/simulacao',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['atrasoMs'],
          properties: {
            atrasoMs: { type: 'integer', minimum: 0, maximum: 60_000 },
            estrategias: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    async (requisicao) => {
      instrumentacao.simular({ atrasoMs: requisicao.body.atrasoMs ?? 0, estrategias: requisicao.body.estrategias ?? [] });
      requisicao.log.warn({ tipo: 'simulacao', simulacao: instrumentacao.simulacao }, 'Simulação de lentidão alterada');
      return instrumentacao.simulacao;
    },
  );
}
