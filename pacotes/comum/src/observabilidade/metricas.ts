import { context, SpanKind, SpanStatusCode, trace, type Context, type Span } from '@opentelemetry/api';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import { extrair, tracer } from './rastreamento';

/** Prefixo das métricas próprias da plataforma; as do Node (process_*, nodejs_*) vêm do prom-client. */
export const PREFIXO = 'cinebridge_';

/**
 * Um registro por serviço, com o rótulo `servico` em todas as séries. As métricas padrão do prom-client
 * trazem CPU do processo, memória heap, event loop e coleta de lixo.
 */
export function criarRegistro(servico: string): Registry {
  const registro = new Registry();
  registro.setDefaultLabels({ servico });
  collectDefaultMetrics({ register: registro });
  return registro;
}

/** Rotas que não entram no trace: o Prometheus e o healthcheck chamam a cada poucos segundos. */
const SEM_TRACE = new Set(['/metrics', '/health']);

interface EstadoRequisicao {
  inicio: bigint;
  span?: Span;
  contexto?: Context;
}

/**
 * Plugin do Fastify que expõe GET /metrics e mede cada requisição: contagem, tempo de resposta (o histograma
 * dá os percentis 50, 90 e 99 no Grafana), tamanho do corpo e erros, por rota e status. Também abre o span
 * de servidor, continuando o trace de quem chamou (cabeçalho `traceparent`), e devolve o id dele em
 * `x-trace-id`, para achar a requisição no Jaeger.
 */
export function instrumentarHttp(app: FastifyInstance, registro: Registry): void {
  const requisicoes = new Counter({
    name: 'http_requisicoes_total',
    help: 'Requisições HTTP atendidas',
    labelNames: ['metodo', 'rota', 'status'],
    registers: [registro],
  });
  const duracao = new Histogram({
    name: 'http_requisicao_duracao_segundos',
    help: 'Tempo de resposta das requisições HTTP',
    labelNames: ['metodo', 'rota', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10],
    registers: [registro],
  });
  const tamanho = new Histogram({
    name: 'http_payload_bytes',
    help: 'Tamanho do corpo das requisições e respostas HTTP',
    labelNames: ['metodo', 'rota', 'direcao'],
    buckets: [100, 500, 1_000, 5_000, 10_000, 50_000, 100_000, 500_000],
    registers: [registro],
  });

  const estados = new WeakMap<FastifyRequest, EstadoRequisicao>();
  const rotaDe = (requisicao: FastifyRequest) => requisicao.routeOptions.url ?? 'desconhecida';

  app.addHook('onRequest', (requisicao, resposta, pronto) => {
    const estado: EstadoRequisicao = { inicio: process.hrtime.bigint() };
    estados.set(requisicao, estado);
    if (SEM_TRACE.has(rotaDe(requisicao))) return pronto();

    const pai = extrair(requisicao.headers);
    const span = tracer().startSpan(
      `${requisicao.method} ${rotaDe(requisicao)}`,
      {
        kind: SpanKind.SERVER,
        attributes: { 'http.request.method': requisicao.method, 'http.route': rotaDe(requisicao), 'url.path': requisicao.url },
      },
      pai,
    );
    estado.span = span;
    estado.contexto = trace.setSpan(pai, span);
    void resposta.header('x-trace-id', span.spanContext().traceId);
    context.with(estado.contexto, pronto);
  });

  // A leitura do corpo acontece em eventos do socket, fora do contexto aberto acima. Aqui, já com o corpo
  // lido, o contexto é restaurado para o handler (e os logs e mensagens que ele produzir) enxergarem o span.
  app.addHook('preValidation', (requisicao, _resposta, pronto) => {
    const contexto = estados.get(requisicao)?.contexto;
    if (contexto) context.with(contexto, pronto);
    else pronto();
  });

  app.addHook('onError', async (requisicao, _resposta, erro) => {
    estados.get(requisicao)?.span?.recordException(erro);
  });

  app.addHook('onResponse', async (requisicao, resposta: FastifyReply) => {
    const estado = estados.get(requisicao);
    if (!estado) return;
    const rota = rotaDe(requisicao);
    if (rota === '/metrics') return;
    const status = String(resposta.statusCode);
    const segundos = Number(process.hrtime.bigint() - estado.inicio) / 1e9;
    requisicoes.inc({ metodo: requisicao.method, rota, status });
    duracao.observe({ metodo: requisicao.method, rota, status }, segundos);
    const entrada = Number(requisicao.headers['content-length'] ?? 0);
    const saida = Number(resposta.getHeader('content-length') ?? 0);
    if (entrada > 0) tamanho.observe({ metodo: requisicao.method, rota, direcao: 'entrada' }, entrada);
    if (saida > 0) tamanho.observe({ metodo: requisicao.method, rota, direcao: 'saida' }, saida);

    if (estado.span) {
      estado.span.setAttribute('http.response.status_code', resposta.statusCode);
      if (resposta.statusCode >= 500) estado.span.setStatus({ code: SpanStatusCode.ERROR });
      estado.span.end();
    }
  });

  app.get('/metrics', async (_requisicao, resposta) => {
    void resposta.header('content-type', registro.contentType);
    return registro.metrics();
  });
}
