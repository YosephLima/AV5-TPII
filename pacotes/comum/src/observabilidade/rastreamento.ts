import {
  context,
  isSpanContextValid,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SimpleSpanProcessor,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type Sampler,
  type SamplingResult,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';

export const NOME_TRACER = 'cinebridge';

/**
 * Amostragem que a governança pode mudar com o serviço rodando. Só decide a raiz do trace (a requisição que
 * chega de fora); os spans seguintes, inclusive nos outros serviços, seguem a decisão do pai, então um trace
 * nunca fica pela metade.
 */
export class AmostragemAjustavel implements Sampler {
  private interno: TraceIdRatioBasedSampler;

  constructor(private taxaAtual = 1) {
    this.interno = new TraceIdRatioBasedSampler(validarTaxa(taxaAtual));
  }

  get taxa(): number {
    return this.taxaAtual;
  }

  definir(taxa: number): void {
    this.taxaAtual = validarTaxa(taxa);
    this.interno = new TraceIdRatioBasedSampler(this.taxaAtual);
  }

  shouldSample(contexto: Context, traceId: string): SamplingResult {
    return this.interno.shouldSample(contexto, traceId);
  }

  toString(): string {
    return `AmostragemAjustavel{${this.taxaAtual}}`;
  }
}

function validarTaxa(taxa: number): number {
  if (!Number.isFinite(taxa) || taxa < 0 || taxa > 1) throw new RangeError('A taxa de amostragem vai de 0 a 1');
  return taxa;
}

export interface OpcoesRastreamento {
  servico: string;
  /** Endereço OTLP/HTTP do coletor (o Jaeger), como http://cinebridge-jaeger:4318. Sem ele, nada é exportado. */
  endpoint?: string;
  taxa?: number;
  /** Para os testes, que guardam os spans em memória. */
  exportador?: SpanExporter;
}

export interface Rastreamento {
  amostragem: AmostragemAjustavel;
  encerrar(): Promise<void>;
}

let contextoRegistrado = false;

/**
 * Liga o OpenTelemetry: gerenciador de contexto (AsyncLocalStorage, que mantém o span ativo através dos
 * `await`), propagação W3C (o cabeçalho `traceparent`) e o provedor que envia os spans ao Jaeger por OTLP.
 */
export function iniciarRastreamento({ servico, endpoint, taxa = 1, exportador }: OpcoesRastreamento): Rastreamento {
  if (!contextoRegistrado) {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    contextoRegistrado = true;
  }
  const amostragem = new AmostragemAjustavel(taxa);
  const processadores = [];
  if (endpoint) {
    processadores.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }) }));
  }
  if (exportador) processadores.push(new SimpleSpanProcessor({ exporter: exportador }));

  const provedor = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': servico }),
    sampler: new ParentBasedSampler({ root: amostragem }),
    spanProcessors: processadores,
  });
  trace.disable();
  trace.setGlobalTracerProvider(provedor);
  return { amostragem, encerrar: () => provedor.shutdown() };
}

export const tracer = () => trace.getTracer(NOME_TRACER);

/** Roda `fn` dentro de um span novo, filho do span ativo, e o encerra com o status certo. */
export function emSpan<T>(
  nome: string,
  fn: (span: Span) => Promise<T> | T,
  opcoes: { tipo?: SpanKind; atributos?: Attributes; pai?: Context } = {},
): Promise<T> {
  const pai = opcoes.pai ?? context.active();
  return tracer().startActiveSpan(nome, { kind: opcoes.tipo ?? SpanKind.INTERNAL, attributes: opcoes.atributos }, pai, async (span) => {
    try {
      return await fn(span);
    } catch (erro) {
      registrarErro(span, erro);
      throw erro;
    } finally {
      span.end();
    }
  });
}

export function registrarErro(span: Span, erro: unknown): void {
  span.recordException(erro instanceof Error ? erro : new Error(String(erro)));
  span.setStatus({ code: SpanStatusCode.ERROR, message: erro instanceof Error ? erro.message : String(erro) });
}

/** O id do trace ativo, que os logs usam como identificador de correlação. */
export function traceAtivo(): { traceId: string; spanId: string } | undefined {
  const span = trace.getActiveSpan()?.spanContext();
  return span && isSpanContextValid(span) ? { traceId: span.traceId, spanId: span.spanId } : undefined;
}

export function injetar(contexto: Context = context.active(), headers: Record<string, string> = {}): Record<string, string> {
  propagation.inject(contexto, headers);
  return headers;
}

export function extrair(headers: Record<string, string | string[] | undefined> | undefined): Context {
  return propagation.extract(context.active(), headers ?? {});
}
