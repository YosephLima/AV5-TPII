import type { Limiares } from './regras';

const numero = (env: Record<string, string | undefined>, nome: string, padrao: number) => {
  const valor = env[nome];
  if (valor === undefined || valor === '') return padrao;
  const n = Number(valor);
  if (!Number.isFinite(n)) throw new Error(`${nome} precisa ser um número`);
  return n;
};

const MB = 1024 * 1024;

/** Padrões do enunciado. O docker-compose.demo.yml encurta janelas e limites para a demonstração caber em minutos. */
export function limiaresDoAmbiente(env: Record<string, string | undefined> = process.env): Limiares {
  return {
    estrategiaRapida: env.ESTRATEGIA_RAPIDA ?? 'orcamento',
    latenciaMaximaS: numero(env, 'LATENCIA_MAXIMA_S', 2),
    janelaLatenciaS: numero(env, 'JANELA_LATENCIA_S', 5 * 60),
    reversaoEstrategiaS: numero(env, 'REVERSAO_ESTRATEGIA_S', 15 * 60),

    cacheAcertoMinimo: numero(env, 'CACHE_ACERTO_MINIMO', 0.3),
    cacheAcertoMaximo: numero(env, 'CACHE_ACERTO_MAXIMO', 0.8),
    cacheLeiturasMinimas: numero(env, 'CACHE_LEITURAS_MINIMAS', 20),
    cacheValidadeMinMs: numero(env, 'CACHE_VALIDADE_MIN_S', 30) * 1000,
    cacheValidadeMaxMs: numero(env, 'CACHE_VALIDADE_MAX_S', 2 * 3600) * 1000,
    cacheCapacidadeMax: numero(env, 'CACHE_CAPACIDADE_MAX', 5000),
    cacheIntervaloS: numero(env, 'CACHE_INTERVALO_S', 5 * 60),

    servicosEscalaveis: (env.SERVICOS_ESCALAVEIS ?? 'cinebridge-profissionais,cinebridge-projetos,cinebridge-notificacoes')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    cpuSubirPercentual: numero(env, 'CPU_SUBIR_PERCENTUAL', 70),
    cpuDescerPercentual: numero(env, 'CPU_DESCER_PERCENTUAL', 30),
    janelaCpuS: numero(env, 'JANELA_CPU_S', 10 * 60),
    replicasExtrasMax: numero(env, 'REPLICAS_EXTRAS_MAX', 2),

    limiteLogsBytes: numero(env, 'LIMITE_LOGS_MB', 512) * MB,
    limiteTracesBytes: numero(env, 'LIMITE_TRACES_MB', 512) * MB,
    horizonteCrescimentoH: numero(env, 'HORIZONTE_CRESCIMENTO_H', 24),
    retencaoLogsH: numero(env, 'RETENCAO_LOGS_H', 24),
    amostragemMinima: numero(env, 'AMOSTRAGEM_MINIMA', 0.1),
    volumeIntervaloS: numero(env, 'VOLUME_INTERVALO_S', 15 * 60),
  };
}
