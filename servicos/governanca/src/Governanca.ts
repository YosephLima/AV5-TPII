import { readFile, writeFile } from 'node:fs/promises';
import {
  ESTADO_INICIAL,
  EXCHANGE_GOVERNANCA,
  type EstadoDesejado,
  type Transporte,
} from '@cinebridge/comum';
import type { Logger } from 'pino';
import { Gauge, type Registry } from 'prom-client';
import type { Auditoria } from './auditoria';
import type { LeitorMetricas } from './leituras';
import { REGRAS, type Acao, type EstadoGovernanca, type Leituras, type Limiares, type Regra } from './regras';

/** O que a governança precisa do Docker; a implementação real é o ClienteDocker. */
export interface Orquestrador {
  replicas(servico: string): Promise<{ Id: string; Names: string[] }[]>;
  criarReplica(servico: string, numero: number): Promise<string>;
  removerReplica(id: string): Promise<void>;
}

export interface DependenciasGovernanca {
  leitor: Pick<LeitorMetricas, 'ler'>;
  transporte: Pick<Transporte, 'difundir'>;
  orquestrador?: Orquestrador;
  apagarLogs?: (anterioresA: Date) => Promise<void>;
  volumes?: () => Partial<Record<'logs' | 'traces', number>>;
  auditoria: Pick<Auditoria, 'registrar'>;
  limiares: Limiares;
  logger: Logger;
  registro: Registry;
  /** Onde o estado é gravado entre reinícios. */
  arquivoEstado?: string;
  regras?: Record<string, Regra>;
  agora?: () => number;
}

const chaveDe = (acao: Acao) => (acao.tipo === 'escalar' ? `escalar:${acao.servico}` : acao.tipo);

/**
 * O laço de controle: a cada ciclo lê as métricas, passa as leituras pelas regras, executa as ações que elas
 * pedirem, audita cada uma e difunde o estado desejado para os serviços. O estado é difundido em todo ciclo,
 * mesmo sem mudança, para que réplicas novas e serviços reiniciados o recebam.
 */
export class Governanca {
  private estado: EstadoGovernanca = { desejado: { ...ESTADO_INICIAL }, ultimaVez: {} };
  private ultimasLeituras: Leituras | undefined;
  private emAndamento = false;
  private readonly agora: () => number;
  private readonly regras: Record<string, Regra>;
  private readonly replicasGauge: Gauge;

  constructor(private readonly d: DependenciasGovernanca) {
    this.agora = d.agora ?? Date.now;
    this.regras = d.regras ?? REGRAS;
    this.replicasGauge = new Gauge({
      name: 'cinebridge_governanca_replicas_extras',
      help: 'Réplicas extras criadas pela governança, por serviço',
      labelNames: ['servico_container'],
      registers: [d.registro],
    });
    const estado = () => this.estado.desejado;
    new Gauge({
      name: 'cinebridge_governanca_estado',
      help: 'Estado desejado difundido pela governança',
      labelNames: ['campo'],
      registers: [d.registro],
      collect() {
        const e = estado();
        this.set({ campo: 'versao' }, e.versao);
        this.set({ campo: 'cache_validade_segundos' }, e.cache.validadeMs / 1000);
        this.set({ campo: 'cache_capacidade' }, e.cache.capacidade);
        this.set({ campo: 'amostragem_traces' }, e.amostragemTraces);
        this.set({ campo: 'estrategia_rapida' }, e.estrategia ? 1 : 0);
      },
    });
  }

  get desejado(): EstadoDesejado {
    return structuredClone(this.estado.desejado);
  }

  get leituras(): Leituras | undefined {
    return this.ultimasLeituras;
  }

  /** Recupera o estado gravado (estratégia, cache, níveis), para um reinício da governança não desfazer nada. */
  async carregar(): Promise<void> {
    if (!this.d.arquivoEstado) return;
    try {
      const gravado = JSON.parse(await readFile(this.d.arquivoEstado, 'utf8')) as EstadoGovernanca;
      this.estado = { desejado: { ...ESTADO_INICIAL, ...gravado.desejado }, ultimaVez: gravado.ultimaVez ?? {} };
      this.d.logger.info({ estado: this.estado }, 'Estado da governança recuperado');
    } catch {
      this.d.logger.info('Sem estado gravado; começando do padrão');
    }
  }

  async ciclo(): Promise<Acao[]> {
    if (this.emAndamento) return [];
    this.emAndamento = true;
    try {
      const replicas = await this.contarReplicas();
      const leituras = await this.d.leitor.ler(replicas, this.d.volumes?.() ?? {});
      this.ultimasLeituras = leituras;
      const contexto = { agora: this.agora(), leituras, estado: this.estado, limiares: this.d.limiares };

      const acoes: Acao[] = [];
      for (const [nome, regra] of Object.entries(this.regras)) {
        try {
          acoes.push(...regra(contexto));
        } catch (erro) {
          this.d.logger.error({ err: erro, regra: nome }, 'Falha ao avaliar a regra');
        }
      }

      let mudou = false;
      for (const acao of acoes) mudou = (await this.executar(acao, replicas)) || mudou;
      if (mudou) {
        this.estado.desejado.versao += 1;
        this.estado.desejado.emitidoEm = new Date(this.agora()).toISOString();
        await this.gravar();
      }
      await this.difundir();
      return acoes;
    } finally {
      this.emAndamento = false;
    }
  }

  async difundir(): Promise<void> {
    await this.d.transporte.difundir(EXCHANGE_GOVERNANCA, this.estado.desejado, { type: 'estado_desejado' });
  }

  /** Executa e audita uma ação. Devolve se o estado desejado mudou. */
  private async executar(acao: Acao, replicas: Record<string, number>): Promise<boolean> {
    const desejado = this.estado.desejado;
    let de: unknown;
    let para: unknown;
    let mudouEstado = false;
    try {
      switch (acao.tipo) {
        case 'trocar_estrategia':
          de = desejado.estrategia ?? 'padrao-da-fabrica';
          para = acao.para ?? 'padrao-da-fabrica';
          desejado.estrategia = acao.para;
          mudouEstado = true;
          break;
        case 'ajustar_cache':
          de = desejado.cache;
          para = acao.para;
          desejado.cache = acao.para;
          mudouEstado = true;
          break;
        case 'ajustar_nivel_log':
          de = desejado.nivelLog;
          para = acao.para;
          desejado.nivelLog = acao.para;
          mudouEstado = true;
          break;
        case 'ajustar_amostragem':
          de = desejado.amostragemTraces;
          para = acao.para;
          desejado.amostragemTraces = acao.para;
          mudouEstado = true;
          break;
        case 'escalar':
          de = replicas[acao.servico] ?? 0;
          para = await this.escalar(acao.servico, acao.direcao);
          break;
        case 'limpar_logs':
          if (!this.d.apagarLogs) throw new Error('Loki não configurado');
          await this.d.apagarLogs(new Date(acao.anterioresA));
          para = { anterioresA: acao.anterioresA };
          break;
      }
      this.estado.ultimaVez[chaveDe(acao)] = this.agora();
      await this.d.auditoria.registrar({
        acao: acao.tipo,
        resultado: 'ok',
        motivo: acao.motivo,
        servico: acao.tipo === 'escalar' ? acao.servico : undefined,
        de,
        para,
      });
      if (!mudouEstado) await this.gravar();
      return mudouEstado;
    } catch (erro) {
      // Uma ação que falhou também conta para o intervalo: sem isso, seria tentada de novo a cada ciclo.
      this.estado.ultimaVez[chaveDe(acao)] = this.agora();
      await this.d.auditoria.registrar({
        acao: acao.tipo,
        resultado: 'falha',
        motivo: acao.motivo,
        servico: acao.tipo === 'escalar' ? acao.servico : undefined,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
      return false;
    }
  }

  private async escalar(servico: string, direcao: 'subir' | 'descer'): Promise<number> {
    const orquestrador = this.d.orquestrador;
    if (!orquestrador) throw new Error('Docker não configurado');
    const existentes = await orquestrador.replicas(servico);
    if (direcao === 'subir') {
      const usados = new Set(existentes.map((r) => Number(/-replica-(\d+)$/.exec(r.Names[0] ?? '')?.[1])));
      let numero = 1;
      while (usados.has(numero)) numero += 1;
      await orquestrador.criarReplica(servico, numero);
      return existentes.length + 1;
    }
    for (const replica of existentes) await orquestrador.removerReplica(replica.Id);
    return 0;
  }

  private async contarReplicas(): Promise<Record<string, number>> {
    const contagem: Record<string, number> = {};
    if (!this.d.orquestrador) return contagem;
    for (const servico of this.d.limiares.servicosEscalaveis) {
      try {
        contagem[servico] = (await this.d.orquestrador.replicas(servico)).length;
        this.replicasGauge.set({ servico_container: servico }, contagem[servico]);
      } catch (erro) {
        this.d.logger.warn({ err: erro, servico }, 'Não foi possível listar as réplicas');
      }
    }
    return contagem;
  }

  private async gravar(): Promise<void> {
    if (!this.d.arquivoEstado) return;
    await writeFile(this.d.arquivoEstado, JSON.stringify(this.estado, null, 2)).catch((erro: unknown) =>
      this.d.logger.error({ err: erro }, 'Falha ao gravar o estado da governança'),
    );
  }
}
