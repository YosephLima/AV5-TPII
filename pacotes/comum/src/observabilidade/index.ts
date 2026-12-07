import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { Gauge, type Registry } from 'prom-client';
import { EXCHANGE_GOVERNANCA, type EstadoDesejado } from '../contratos/governanca';
import type { Transporte } from '../mensageria/Transporte';
import { criarLogger, NIVEIS_LOG, redirecionarConsole } from './logs';
import { criarRegistro, instrumentarHttp } from './metricas';
import { iniciarRastreamento, type AmostragemAjustavel, type OpcoesRastreamento } from './rastreamento';
import { TransporteRastreado } from './TransporteRastreado';

export * from './logs';
export * from './metricas';
export * from './rastreamento';
export * from './TransporteRastreado';

export type AplicarEstado = (estado: EstadoDesejado) => void;

/** Os três pilares de um serviço (métricas, logs e traces), montados de uma vez a partir do ambiente. */
export interface Observabilidade {
  servico: string;
  logger: Logger;
  registro: Registry;
  amostragem: AmostragemAjustavel;
  /** Métricas e spans HTTP, e a rota /metrics. */
  instrumentar(app: FastifyInstance): void;
  /** O transporte com propagação do trace nas mensagens. */
  rastrear(transporte: Transporte): Transporte;
  /**
   * Assina o estado desejado que a governança difunde. Nível de log e amostragem valem para todos os serviços;
   * o que for específico (estratégia e cache, na api) vem em `aplicar`.
   */
  seguirGovernanca(transporte: Transporte, aplicar?: AplicarEstado): Promise<void>;
  encerrar(): Promise<void>;
}

export interface OpcoesObservabilidade extends Partial<OpcoesRastreamento> {
  nivelLog?: string;
  /** Sem redirecionar o console (nos testes, por exemplo). */
  manterConsole?: boolean;
}

export function iniciarObservabilidade(
  servico: string,
  opcoes: OpcoesObservabilidade = {},
  env: Record<string, string | undefined> = process.env,
): Observabilidade {
  const logger = criarLogger(servico, opcoes.nivelLog ?? env.NIVEL_LOG ?? 'info');
  if (!opcoes.manterConsole) redirecionarConsole(logger);
  const rastreamento = iniciarRastreamento({
    servico,
    endpoint: opcoes.endpoint ?? env.OTEL_EXPORTER_OTLP_ENDPOINT,
    taxa: opcoes.taxa ?? Number(env.AMOSTRAGEM_TRACES ?? 1),
    exportador: opcoes.exportador,
  });
  const registro = criarRegistro(servico);
  const amostragem = rastreamento.amostragem;

  const versao = new Gauge({ name: 'cinebridge_config_versao', help: 'Versão do estado desejado aplicada', registers: [registro] });
  const taxa = new Gauge({
    name: 'cinebridge_config_amostragem_traces',
    help: 'Fração dos traces enviada ao Jaeger',
    registers: [registro],
    collect() {
      this.set(amostragem.taxa);
    },
  });
  const nivel = new Gauge({
    name: 'cinebridge_config_nivel_log',
    help: 'Nível de log em vigor (1 no nível ativo)',
    labelNames: ['nivel'],
    registers: [registro],
    collect() {
      for (const n of NIVEIS_LOG) this.set({ nivel: n }, logger.level === n ? 1 : 0);
    },
  });
  void taxa;
  void nivel;

  let aplicada = -1;
  return {
    servico,
    logger,
    registro,
    amostragem,
    instrumentar: (app) => instrumentarHttp(app, registro),
    rastrear: (transporte) => new TransporteRastreado(transporte),
    async seguirGovernanca(transporte, aplicar) {
      await transporte.assinarDifusao(EXCHANGE_GOVERNANCA, async ({ corpo }) => {
        const estado = corpo as EstadoDesejado;
        if (typeof estado?.versao !== 'number' || estado.versao === aplicada) return;
        const antes = { nivelLog: logger.level, amostragem: amostragem.taxa };
        if ((NIVEIS_LOG as readonly string[]).includes(estado.nivelLog)) logger.level = estado.nivelLog;
        amostragem.definir(estado.amostragemTraces);
        aplicar?.(estado);
        aplicada = estado.versao;
        versao.set(estado.versao);
        // warn: precisa aparecer mesmo quando a própria mudança sobe o nível de log.
        logger.warn({ tipo: 'configuracao', versao: estado.versao, antes, estado }, 'Configuração da governança aplicada');
      });
    },
    encerrar: () => rastreamento.encerrar(),
  };
}
