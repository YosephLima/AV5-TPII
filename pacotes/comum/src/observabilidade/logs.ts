import { hostname } from 'node:os';
import { format } from 'node:util';
import pino, { type DestinationStream, type Logger } from 'pino';
import { traceAtivo } from './rastreamento';

export const NIVEIS_LOG = ['debug', 'info', 'warn', 'error'] as const;
export type NivelLog = (typeof NIVEIS_LOG)[number];

/**
 * Log estruturado em JSON na saída padrão, uma linha por evento, no formato que o Loki indexa:
 * timestamp, nivel, servico, instancia, correlacao (o id do trace ativo), mensagem e os metadados do evento.
 * O Docker guarda a saída (driver json-file) e o Alloy a envia ao Loki.
 */
export function criarLogger(servico: string, nivel: string = 'info', destino?: DestinationStream): Logger {
  return pino(
    {
      level: nivel,
      base: { servico, instancia: hostname() },
      messageKey: 'mensagem',
      timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
      formatters: { level: (rotulo) => ({ nivel: rotulo }) },
      // O id do trace liga o log ao Jaeger: no Grafana, um clique na linha abre o trace.
      mixin: () => {
        const ativo = traceAtivo();
        return ativo ? { correlacao: ativo.traceId, span: ativo.spanId } : {};
      },
    },
    destino,
  );
}

/**
 * O código das AVs anteriores e algumas bibliotecas escrevem com console.*. Redirecionar para o logger faz
 * toda linha que o serviço produz sair em JSON, com serviço e correlação.
 */
export function redirecionarConsole(logger: Logger): void {
  console.log = (...args: unknown[]) => logger.info(format(...args));
  console.info = console.log;
  console.debug = (...args: unknown[]) => logger.debug(format(...args));
  console.warn = (...args: unknown[]) => logger.warn(format(...args));
  console.error = (...args: unknown[]) => {
    const [primeiro, ...resto] = args;
    if (primeiro instanceof Error) logger.error({ err: primeiro }, resto.length ? format(...resto) : primeiro.message);
    else logger.error(format(...args));
  };
}
