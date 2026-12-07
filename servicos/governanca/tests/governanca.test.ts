import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criarLogger, EXCHANGE_GOVERNANCA, TransporteMemoria, type EstadoDesejado } from '@cinebridge/comum';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { Auditoria } from '../src/auditoria';
import { limiaresDoAmbiente } from '../src/config';
import { percentualCpu } from '../src/estatisticas';
import { Governanca, type Orquestrador } from '../src/Governanca';
import { LeitorMetricas } from '../src/leituras';
import type { Amostra, Prometheus } from '../src/prometheus';
import type { Leituras } from '../src/regras';

const logger = criarLogger('teste', 'silent');

/** Prometheus de mentira: responde conforme o início da consulta. */
class PrometheusFalso implements Prometheus {
  consultas: string[] = [];
  constructor(private readonly respostas: Record<string, Amostra[]>) {}
  async consultar(promql: string): Promise<Amostra[]> {
    this.consultas.push(promql);
    const chave = Object.keys(this.respostas).find((k) => promql.startsWith(k));
    return chave ? (this.respostas[chave] ?? []) : [];
  }
}

class DockerFalso implements Orquestrador {
  criadas: string[] = [];
  removidas: string[] = [];
  private readonly existentes: { Id: string; Names: string[] }[] = [];
  async replicas() {
    return [...this.existentes];
  }
  async criarReplica(servico: string, numero: number) {
    const nome = `${servico}-replica-${numero}`;
    this.criadas.push(nome);
    this.existentes.push({ Id: nome, Names: [`/${nome}`] });
    return nome;
  }
  async removerReplica(id: string) {
    this.removidas.push(id);
    this.existentes.splice(this.existentes.findIndex((r) => r.Id === id), 1);
  }
}

async function montar(leituras: Partial<Leituras>, orquestrador?: Orquestrador) {
  const dir = await mkdtemp(join(tmpdir(), 'governanca-'));
  const registro = new Registry();
  const transporte = new TransporteMemoria();
  const recebidos: EstadoDesejado[] = [];
  await transporte.assinarDifusao(EXCHANGE_GOVERNANCA, async ({ corpo }) => void recebidos.push(corpo as EstadoDesejado));
  const auditoria = new Auditoria(join(dir, 'auditoria.jsonl'), logger, registro);
  const opcoes = {
    leitor: {
      ler: async (replicas: Record<string, number>) => ({
        cpu: {},
        volumes: { logs: undefined, traces: undefined },
        ...leituras,
        replicas,
      }),
    },
    transporte,
    orquestrador,
    auditoria,
    limiares: limiaresDoAmbiente({ SERVICOS_ESCALAVEIS: 'cinebridge-profissionais' }),
    logger,
    registro,
    arquivoEstado: join(dir, 'estado.json'),
  };
  const governanca = new Governanca(opcoes);
  return { governanca, transporte, recebidos, auditoria, opcoes };
}

describe('Governanca', () => {
  it('latência alta: troca a estratégia, audita e difunde a nova versão do estado', async () => {
    const { governanca, transporte, recebidos, auditoria } = await montar({
      latenciaPrincipal: { minimo: 2.5, maximo: 3, cobertura: 1 },
    });
    const acoes = await governanca.ciclo();
    await transporte.ocioso();

    expect(acoes.map((a) => a.tipo)).toEqual(['trocar_estrategia']);
    expect(recebidos.at(-1)).toMatchObject({ versao: 1, estrategia: 'orcamento' });
    const [registro] = await auditoria.ultimas();
    expect(registro).toMatchObject({ acao: 'trocar_estrategia', resultado: 'ok', de: 'padrao-da-fabrica', para: 'orcamento' });
  });

  it('sem nada a fazer, difunde o mesmo estado (para réplicas novas e serviços reiniciados)', async () => {
    const { governanca, transporte, recebidos } = await montar({});
    await governanca.ciclo();
    await governanca.ciclo();
    await transporte.ocioso();
    expect(recebidos.map((e) => e.versao)).toEqual([0, 0]);
  });

  it('CPU alta sobe réplica pelo Docker; CPU baixa remove as extras', async () => {
    const docker = new DockerFalso();
    const alta = await montar({ cpu: { 'cinebridge-profissionais': { minimo: 90, maximo: 95, cobertura: 1 } } }, docker);
    await alta.governanca.ciclo();
    expect(docker.criadas).toEqual(['cinebridge-profissionais-replica-1']);

    const baixa = await montar({ cpu: { 'cinebridge-profissionais': { minimo: 1, maximo: 5, cobertura: 1 } } }, docker);
    await baixa.governanca.ciclo();
    expect(docker.removidas).toEqual(['cinebridge-profissionais-replica-1']);
  });

  it('ação que falha é auditada como falha e não muda o estado', async () => {
    const { governanca, auditoria } = await montar({ cpu: { 'cinebridge-profissionais': { minimo: 90, maximo: 95, cobertura: 1 } } });
    await governanca.ciclo();
    const [registro] = await auditoria.ultimas();
    expect(registro).toMatchObject({ acao: 'escalar', resultado: 'falha', erro: 'Docker não configurado' });
    expect(governanca.desejado.versao).toBe(0);
  });

  it('o estado sobrevive a um reinício da governança', async () => {
    const primeira = await montar({ latenciaPrincipal: { minimo: 3, maximo: 3, cobertura: 1 } });
    await primeira.governanca.ciclo();

    const segunda = new Governanca({ ...primeira.opcoes, registro: new Registry() });
    await segunda.carregar();
    expect(segunda.desejado).toMatchObject({ versao: 1, estrategia: 'orcamento' });
  });
});

describe('LeitorMetricas', () => {
  it('monta a janela sustentada com mínimo, máximo e cobertura', async () => {
    const prometheus = new PrometheusFalso({
      'min_over_time(((histogram_quantile': [{ rotulos: {}, valor: 2.2 }],
      'max_over_time(((histogram_quantile': [{ rotulos: {}, valor: 4 }],
      'count_over_time(((histogram_quantile': [{ rotulos: {}, valor: 10 }],
      'sum(rate(cinebridge_cache_leituras_total{resultado="acerto"}': [{ rotulos: {}, valor: 0.25 }],
      'sum(increase(': [{ rotulos: {}, valor: 40 }],
    });
    const leitor = new LeitorMetricas(prometheus, limiaresDoAmbiente({}));
    const leituras = await leitor.ler({}, { logs: 1000 });

    expect(leituras.latenciaPrincipal).toEqual({ minimo: 2.2, maximo: 4, cobertura: 0.5 });
    expect(leituras.cache).toEqual({ taxaAcerto: 0.25, leituras: 40 });
    expect(leituras.volumes.logs).toEqual({ bytes: 1000, crescimentoPorHora: 0 });
    expect(prometheus.consultas.some((c) => c.includes('estrategia!="orcamento"'))).toBe(true);
  });
});

describe('percentualCpu', () => {
  const estatisticas = {
    cpu_stats: { cpu_usage: { total_usage: 1_500_000_000 }, system_cpu_usage: 20_000_000_000, online_cpus: 8 },
    precpu_stats: { cpu_usage: { total_usage: 1_000_000_000 }, system_cpu_usage: 12_000_000_000 },
    memory_stats: {},
  };

  it('sem limite, como o docker stats: meio núcleo é 50%', () => {
    expect(percentualCpu(estatisticas)).toBeCloseTo(50, 5);
  });

  it('em relação ao limite do container: meio núcleo num limite de 0,5 é 100%', () => {
    expect(percentualCpu(estatisticas, 0.5)).toBeCloseTo(100, 5);
  });
});
