import { Writable } from 'node:stream';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ClienteRpc,
  criarLogger,
  emSpan,
  EXCHANGE_GOVERNANCA,
  iniciarObservabilidade,
  ServidorRpc,
  TransporteMemoria,
  TransporteRastreado,
  type EstadoDesejado,
} from '../src';
import { AmostragemAjustavel, iniciarRastreamento } from '../src/observabilidade/rastreamento';

const spans = new InMemorySpanExporter();
iniciarRastreamento({ servico: 'teste', exportador: spans });
beforeEach(() => spans.reset());

function linhas() {
  const saida: Record<string, unknown>[] = [];
  const destino = new Writable({
    write(pedaco, _codificacao, pronto) {
      saida.push(JSON.parse(String(pedaco)) as Record<string, unknown>);
      pronto();
    },
  });
  return { saida, destino };
}

describe('TransporteRastreado', () => {
  it('leva o trace da api ao serviço que responde o RPC e de volta', async () => {
    const transporte = new TransporteRastreado(new TransporteMemoria());
    let traceNoServidor: string | undefined;
    await new ServidorRpc(transporte, 'consulta-teste', {
      eco: async (dados: unknown) => {
        traceNoServidor = (await import('../src')).traceAtivo()?.traceId;
        return dados;
      },
    }).iniciar();
    const cliente = await new ClienteRpc(transporte, 1000).iniciar();

    const traceNaApi = await emSpan('POST /recomendacoes', async (span) => {
      await expect(cliente.chamar('consulta-teste', 'eco', { a: 1 })).resolves.toEqual({ a: 1 });
      return span.spanContext().traceId;
    });

    expect(traceNoServidor).toBe(traceNaApi);
    const nomes = spans.getFinishedSpans().map((s) => s.name);
    expect(nomes).toEqual(
      expect.arrayContaining(['consulta-teste publicar', 'consulta-teste processar', 'resposta-rpc publicar', 'resposta-rpc processar']),
    );
    expect(new Set(spans.getFinishedSpans().map((s) => s.spanContext().traceId))).toEqual(new Set([traceNaApi]));
  });

  it('mensagem sem traceparent começa um trace novo', async () => {
    const transporte = new TransporteRastreado(new TransporteMemoria());
    await transporte.declararFila('eventos');
    const recebidos: unknown[] = [];
    await transporte.consumir('eventos', async ({ propriedades }) => {
      recebidos.push(propriedades.headers?.traceparent);
    });
    await transporte.enviar('eventos', { x: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});

describe('difusão', () => {
  it('todas as instâncias recebem a mesma mensagem', async () => {
    const transporte = new TransporteMemoria();
    const recebidas: string[] = [];
    await transporte.assinarDifusao('config', async () => void recebidas.push('a'));
    await transporte.assinarDifusao('config', async () => void recebidas.push('b'));
    await transporte.difundir('config', { versao: 1 });
    await transporte.ocioso();
    expect(recebidas.sort()).toEqual(['a', 'b']);
  });
});

describe('criarLogger', () => {
  it('escreve JSON com os campos combinados e o id do trace como correlação', async () => {
    const { saida, destino } = linhas();
    const logger = criarLogger('cinebridge-teste', 'info', destino);
    const traceId = await emSpan('operacao', async (span) => {
      logger.info({ projetoId: 'p1' }, 'equipe recomendada');
      return span.spanContext().traceId;
    });
    expect(saida[0]).toMatchObject({
      nivel: 'info',
      servico: 'cinebridge-teste',
      correlacao: traceId,
      mensagem: 'equipe recomendada',
      projetoId: 'p1',
    });
    expect(Date.parse(String(saida[0]?.timestamp))).not.toBeNaN();
  });
});

describe('iniciarObservabilidade', () => {
  it('expõe /metrics e mede as rotas, com o trace ativo no handler mesmo com corpo', async () => {
    const obs = iniciarObservabilidade('cinebridge-teste', { manterConsole: true, exportador: spans }, {});
    const app = Fastify();
    obs.instrumentar(app);
    let traceNoHandler: string | undefined;
    app.post('/eco', async (requisicao) => {
      traceNoHandler = (await import('../src')).traceAtivo()?.traceId;
      return requisicao.body;
    });

    const resposta = await app.inject({ method: 'POST', url: '/eco', payload: { a: 1 } });
    expect(resposta.statusCode).toBe(200);
    expect(traceNoHandler).toBe(resposta.headers['x-trace-id']);

    const metricas = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    expect(metricas).toContain('http_requisicoes_total{metodo="POST",rota="/eco",status="200",servico="cinebridge-teste"} 1');
    expect(metricas).toContain('http_requisicao_duracao_segundos_bucket');
    expect(metricas).toContain('process_cpu_seconds_total');
    await app.close();
  });

  it('segue o estado desejado da governança: nível de log, amostragem e o que for do serviço', async () => {
    const obs = iniciarObservabilidade('cinebridge-teste', { manterConsole: true }, {});
    const transporte = new TransporteMemoria();
    const aplicados: EstadoDesejado[] = [];
    await obs.seguirGovernanca(transporte, (estado) => aplicados.push(estado));
    const estado: EstadoDesejado = {
      versao: 3,
      emitidoEm: new Date().toISOString(),
      estrategia: 'orcamento',
      cache: { validadeMs: 1000, capacidade: 10 },
      nivelLog: 'warn',
      amostragemTraces: 0.25,
    };
    await transporte.difundir(EXCHANGE_GOVERNANCA, estado);
    await transporte.difundir(EXCHANGE_GOVERNANCA, estado);
    await transporte.ocioso();

    expect(aplicados).toHaveLength(1);
    expect(obs.logger.level).toBe('warn');
    expect(obs.amostragem.taxa).toBe(0.25);
  });
});

describe('AmostragemAjustavel', () => {
  it('recusa taxa fora de 0 a 1', () => {
    expect(() => new AmostragemAjustavel(2)).toThrow(RangeError);
  });
});
