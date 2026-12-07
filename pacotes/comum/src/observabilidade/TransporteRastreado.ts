import { context, SpanKind } from '@opentelemetry/api';
import type { OpcoesConsumo, Propriedades, Tratador, Transporte } from '../mensageria/Transporte';
import { emSpan, extrair, injetar } from './rastreamento';

/** Filas exclusivas têm nome gerado pelo broker; no trace, aparecem pelo papel que cumprem. */
const destino = (fila: string) => (fila.startsWith('amq.gen-') ? 'resposta-rpc' : fila);

/**
 * Decorator do Transporte: cada mensagem enviada leva o `traceparent` do span ativo nos cabeçalhos, e cada
 * mensagem consumida abre um span filho dele. Assim uma requisição que chega na api pode ser seguida pelos
 * serviços que ela aciona pelo RabbitMQ. Os serviços continuam falando só com a interface Transporte.
 */
export class TransporteRastreado implements Transporte {
  constructor(private readonly interno: Transporte) {}

  declararFila(fila: string): Promise<void> {
    return this.interno.declararFila(fila);
  }

  declararFilaExclusiva(): Promise<string> {
    return this.interno.declararFilaExclusiva();
  }

  enviar(fila: string, corpo: unknown, propriedades: Propriedades = {}): Promise<void> {
    return this.produzir(destino(fila), propriedades, (comCabecalhos) => this.interno.enviar(fila, corpo, comCabecalhos));
  }

  difundir(exchange: string, corpo: unknown, propriedades: Propriedades = {}): Promise<void> {
    return this.produzir(exchange, propriedades, (comCabecalhos) => this.interno.difundir(exchange, corpo, comCabecalhos));
  }

  consumir(fila: string, tratar: Tratador, opcoes?: OpcoesConsumo): Promise<void> {
    return this.interno.consumir(fila, this.consumidor(destino(fila), tratar), opcoes);
  }

  assinarDifusao(exchange: string, tratar: Tratador): Promise<void> {
    return this.interno.assinarDifusao(exchange, this.consumidor(exchange, tratar));
  }

  conectado(): boolean {
    return this.interno.conectado();
  }

  fechar(): Promise<void> {
    return this.interno.fechar();
  }

  private produzir(nome: string, propriedades: Propriedades, enviar: (p: Propriedades) => Promise<void>) {
    return emSpan(
      `${nome} publicar`,
      async () => enviar({ ...propriedades, headers: { ...propriedades.headers, ...injetar(context.active()) } }),
      { tipo: SpanKind.PRODUCER, atributos: atributos(nome, propriedades) },
    );
  }

  private consumidor(nome: string, tratar: Tratador): Tratador {
    return (mensagem) =>
      emSpan(`${nome} processar`, () => tratar(mensagem), {
        tipo: SpanKind.CONSUMER,
        atributos: atributos(nome, mensagem.propriedades),
        pai: extrair(mensagem.propriedades.headers),
      });
  }
}

function atributos(nome: string, propriedades: Propriedades) {
  return {
    'messaging.system': 'rabbitmq',
    'messaging.destination.name': nome,
    ...(propriedades.type ? { 'messaging.operation.type': propriedades.type } : {}),
    ...(propriedades.messageId ? { 'messaging.message.id': propriedades.messageId } : {}),
  };
}
