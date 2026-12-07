import type { EstadoDesejado, NivelLog } from '@cinebridge/comum';

/** Uma leitura sustentada: o pior (ou melhor) valor da janela e quanto da janela tinha dado. */
export interface Janela {
  /** Menor valor observado na janela. */
  minimo: number;
  /** Maior valor observado na janela. */
  maximo: number;
  /** Fração da janela com dado, de 0 a 1. Sem tráfego, a latência não existe e a janela não está completa. */
  cobertura: number;
}

/** O que a governança lê do Prometheus (e dos volumes) a cada ciclo. */
export interface Leituras {
  /** Latência p90 do recomendador principal (toda estratégia menos a rápida), em segundos. */
  latenciaPrincipal?: Janela;
  /** Taxa de acerto do cache e quantas leituras a sustentam, na janela do cache. */
  cache?: { taxaAcerto: number; leituras: number };
  /** Uso médio de CPU de cada serviço escalável (média das réplicas), em % do limite do container. */
  cpu: Record<string, Janela>;
  /** Réplicas extras que existem agora, por serviço. */
  replicas: Record<string, number>;
  /** Tamanho dos dados de logs (Loki) e traces (Jaeger), em bytes, e o crescimento por hora. */
  volumes: Record<'logs' | 'traces', { bytes: number; crescimentoPorHora: number } | undefined>;
}

/** Limiares e janelas das regras. Os padrões seguem o enunciado; o compose de demonstração encurta as janelas. */
export interface Limiares {
  estrategiaRapida: string;
  latenciaMaximaS: number;
  janelaLatenciaS: number;
  /** Quanto tempo a estratégia rápida fica antes de a governança testar de novo a principal. */
  reversaoEstrategiaS: number;

  cacheAcertoMinimo: number;
  cacheAcertoMaximo: number;
  cacheLeiturasMinimas: number;
  cacheValidadeMinMs: number;
  cacheValidadeMaxMs: number;
  cacheCapacidadeMax: number;
  /** Intervalo mínimo entre dois ajustes do cache, para medir o efeito do anterior antes de mexer de novo. */
  cacheIntervaloS: number;

  servicosEscalaveis: string[];
  cpuSubirPercentual: number;
  cpuDescerPercentual: number;
  janelaCpuS: number;
  replicasExtrasMax: number;

  limiteLogsBytes: number;
  limiteTracesBytes: number;
  /** Projeção: age antes de estourar se, no ritmo atual, o limite for atingido dentro deste horizonte. */
  horizonteCrescimentoH: number;
  retencaoLogsH: number;
  amostragemMinima: number;
  /** Intervalo mínimo entre duas limpezas, ou dois ajustes de amostragem: o volume demora a refletir a ação. */
  volumeIntervaloS: number;
}

/** Memória da governança entre ciclos, gravada em disco para sobreviver a um reinício. */
export interface EstadoGovernanca {
  desejado: EstadoDesejado;
  /** Quando cada ação aconteceu pela última vez (ms), para os intervalos mínimos. */
  ultimaVez: Record<string, number>;
}

export type Acao =
  | { tipo: 'trocar_estrategia'; para: string | null; motivo: string }
  | { tipo: 'ajustar_cache'; para: EstadoDesejado['cache']; motivo: string }
  | { tipo: 'escalar'; servico: string; direcao: 'subir' | 'descer'; motivo: string }
  | { tipo: 'ajustar_nivel_log'; para: NivelLog; motivo: string }
  | { tipo: 'ajustar_amostragem'; para: number; motivo: string }
  | { tipo: 'limpar_logs'; anterioresA: string; motivo: string };

export interface Contexto {
  agora: number;
  leituras: Leituras;
  estado: EstadoGovernanca;
  limiares: Limiares;
}

/** Uma regra lê o contexto e diz o que fazer; quem executa é a Governanca. Assim as regras são puras e testáveis. */
export type Regra = (contexto: Contexto) => Acao[];

/** A janela vale se teve dado em quase todo o período (folga para um scrape perdido). */
export const COBERTURA_MINIMA = 0.8;

export const sustentada = (janela: Janela | undefined): janela is Janela =>
  janela !== undefined && janela.cobertura >= COBERTURA_MINIMA;

export const passouDesde = (contexto: Contexto, acao: string, segundos: number) =>
  contexto.agora - (contexto.estado.ultimaVez[acao] ?? 0) >= segundos * 1000;
