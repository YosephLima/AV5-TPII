import type { NivelLog } from '../observabilidade/logs';

/** Exchange fanout por onde a governança difunde o estado desejado; cada instância de serviço tem a sua fila. */
export const EXCHANGE_GOVERNANCA = 'governanca.configuracao';

/**
 * O que a governança quer que os serviços façam. Vai inteiro em toda mensagem (não só o que mudou) e é reenviado
 * a cada ciclo: uma réplica que acabou de subir, ou um serviço que reiniciou, recebe a configuração vigente
 * em segundos, e uma mensagem perdida não deixa ninguém para trás.
 */
export interface EstadoDesejado {
  /** Sobe a cada mudança; o serviço ignora uma versão que já aplicou. */
  versao: number;
  emitidoEm: string;
  /** Estratégia que a api usa nos projetos sem estratégia própria; null volta ao recomendador de cada fábrica. */
  estrategia: string | null;
  cache: { validadeMs: number; capacidade: number };
  nivelLog: NivelLog;
  /** Fração dos traces enviados ao Jaeger, de 0 a 1. */
  amostragemTraces: number;
}

export const ESTADO_INICIAL: EstadoDesejado = {
  versao: 0,
  emitidoEm: new Date(0).toISOString(),
  estrategia: null,
  cache: { validadeMs: 10 * 60_000, capacidade: 500 },
  nivelLog: 'info',
  amostragemTraces: 1,
};
