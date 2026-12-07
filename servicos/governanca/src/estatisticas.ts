import { Gauge, type Registry } from 'prom-client';
import { nomeDoContainer, servicoDoContainer, type ClienteDocker, type Estatisticas } from './docker';

/**
 * CPU e memória de cada container, lidas pela API do Docker (o mesmo que `docker stats` mostra) e expostas em
 * /metrics para o Prometheus. Faz o papel do cAdvisor, que no Docker Desktop (Windows) depende de caminhos do
 * host que não existem lá. A CPU é medida em relação ao limite do container (`cpus:` no compose); sem limite,
 * como no `docker stats`, em que 100% é um núcleo inteiro.
 */
export class ColetorContainers {
  private readonly cpu: Gauge;
  private readonly memoria: Gauge;
  private readonly memoriaLimite: Gauge;
  private readonly limites = new Map<string, number>();

  constructor(
    private readonly docker: ClienteDocker,
    registro: Registry,
  ) {
    const labelNames = ['container', 'servico_container'];
    this.cpu = new Gauge({
      name: 'cinebridge_container_cpu_percentual',
      help: 'Uso de CPU do container, em % do limite de CPU dele',
      labelNames,
      registers: [registro],
    });
    this.memoria = new Gauge({
      name: 'cinebridge_container_memoria_bytes',
      help: 'Memória em uso pelo container (sem o cache de páginas)',
      labelNames,
      registers: [registro],
    });
    this.memoriaLimite = new Gauge({
      name: 'cinebridge_container_memoria_limite_bytes',
      help: 'Limite de memória do container',
      labelNames,
      registers: [registro],
    });
  }

  async atualizar(): Promise<void> {
    const containers = await this.docker.containers();
    const leituras = await Promise.allSettled(
      containers.map(async (c) => ({ c, estatisticas: await this.docker.estatisticas(c.Id), limite: await this.limiteCpu(c.Id) })),
    );
    this.cpu.reset();
    this.memoria.reset();
    this.memoriaLimite.reset();
    for (const leitura of leituras) {
      if (leitura.status !== 'fulfilled') continue;
      const { c, estatisticas, limite } = leitura.value;
      const rotulos = { container: nomeDoContainer(c), servico_container: servicoDoContainer(c) };
      const cpu = percentualCpu(estatisticas, limite);
      if (cpu !== undefined) this.cpu.set(rotulos, cpu);
      const memoria = memoriaEmUso(estatisticas);
      if (memoria !== undefined) this.memoria.set(rotulos, memoria);
      if (estatisticas.memory_stats.limit) this.memoriaLimite.set(rotulos, estatisticas.memory_stats.limit);
    }
  }

  /** Limite de CPU do container em núcleos (0 = sem limite). Lido uma vez por container. */
  private async limiteCpu(id: string): Promise<number> {
    const guardado = this.limites.get(id);
    if (guardado !== undefined) return guardado;
    const limite = ((await this.docker.inspecionar(id)).HostConfig.NanoCpus ?? 0) / 1e9;
    this.limites.set(id, limite);
    return limite;
  }
}

/** A conta do `docker stats`: fração do tempo de CPU da máquina usada pelo container entre as duas leituras. */
export function percentualCpu(e: Estatisticas, limiteNucleos = 0): number | undefined {
  const usoContainer = e.cpu_stats.cpu_usage.total_usage - e.precpu_stats.cpu_usage.total_usage;
  const usoSistema = (e.cpu_stats.system_cpu_usage ?? 0) - (e.precpu_stats.system_cpu_usage ?? 0);
  const nucleos = e.cpu_stats.online_cpus ?? 1;
  if (usoSistema <= 0 || usoContainer < 0) return undefined;
  const nucleosUsados = (usoContainer / usoSistema) * nucleos;
  const referencia = limiteNucleos > 0 ? limiteNucleos : 1;
  return (nucleosUsados / referencia) * 100;
}

/** Como o `docker stats`: uso total menos o cache de arquivos inativo (cgroup v2 ou v1). */
export function memoriaEmUso(e: Estatisticas): number | undefined {
  const uso = e.memory_stats.usage;
  if (uso === undefined) return undefined;
  const cache = e.memory_stats.stats?.inactive_file ?? e.memory_stats.stats?.total_inactive_file ?? 0;
  return Math.max(uso - cache, 0);
}
