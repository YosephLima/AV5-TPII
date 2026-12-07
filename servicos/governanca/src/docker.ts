import { request } from 'node:http';

export const ROTULO_REPLICA = 'cinebridge.replica-de';
const ROTULO_PROJETO = 'com.docker.compose.project';
const ROTULO_SERVICO = 'com.docker.compose.service';
const ROTULO_NUMERO = 'com.docker.compose.container-number';

export interface Container {
  Id: string;
  Names: string[];
  Labels: Record<string, string>;
  State: string;
}

export interface Inspecao {
  Id: string;
  Name: string;
  Config: {
    Image: string;
    Env: string[];
    Cmd: string[] | null;
    Entrypoint: string[] | null;
    WorkingDir: string;
    User: string;
    Labels: Record<string, string>;
    Healthcheck?: unknown;
    ExposedPorts?: Record<string, object>;
  };
  HostConfig: { NanoCpus?: number; Memory?: number; LogConfig?: unknown; Binds?: string[] | null };
  NetworkSettings: { Networks: Record<string, unknown> };
}

export interface Estatisticas {
  cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
  memory_stats: { usage?: number; limit?: number; stats?: Record<string, number> };
}

export class ErroDocker extends Error {
  constructor(
    readonly status: number,
    mensagem: string,
  ) {
    super(`Docker ${status}: ${mensagem}`);
    this.name = 'ErroDocker';
  }
}

/**
 * Cliente mínimo da API do Docker Engine, por HTTP no socket montado no container. No Linux é o socket do
 * daemon; no Windows (Docker Desktop), o daemon roda numa VM Linux e expõe o mesmo caminho aos containers,
 * então o mesmo código funciona nos dois.
 */
export class ClienteDocker {
  constructor(
    private readonly socket = '/var/run/docker.sock',
    private readonly projeto = 'cinebridge',
  ) {}

  private requisitar<T>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
    const dados = corpo === undefined ? undefined : JSON.stringify(corpo);
    return new Promise((resolver, rejeitar) => {
      const req = request(
        {
          socketPath: this.socket,
          path: `/v1.44${caminho}`,
          method: metodo,
          headers: dados ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(dados) } : {},
          timeout: 30_000,
        },
        (res) => {
          const partes: Buffer[] = [];
          res.on('data', (p: Buffer) => partes.push(p));
          res.on('end', () => {
            const texto = Buffer.concat(partes).toString('utf8');
            const status = res.statusCode ?? 0;
            if (status >= 400) return rejeitar(new ErroDocker(status, extrairMensagem(texto)));
            resolver((texto ? JSON.parse(texto) : undefined) as T);
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error(`Docker: sem resposta em ${caminho}`)));
      req.on('error', rejeitar);
      if (dados) req.write(dados);
      req.end();
    });
  }

  async versao(): Promise<string> {
    return (await this.requisitar<{ Version: string }>('GET', '/version')).Version;
  }

  /** Containers da plataforma (o projeto do compose), inclusive as réplicas que a governança criou. */
  containers(): Promise<Container[]> {
    const filtros = encodeURIComponent(JSON.stringify({ label: [`${ROTULO_PROJETO}=${this.projeto}`] }));
    return this.requisitar('GET', `/containers/json?filters=${filtros}`);
  }

  inspecionar(id: string): Promise<Inspecao> {
    return this.requisitar('GET', `/containers/${encodeURIComponent(id)}/json`);
  }

  /** Uma leitura; o Docker devolve também a anterior (precpu_stats), de onde sai o uso de CPU no intervalo. */
  estatisticas(id: string): Promise<Estatisticas> {
    return this.requisitar('GET', `/containers/${encodeURIComponent(id)}/stats?stream=false`);
  }

  async replicas(servico: string): Promise<Container[]> {
    const filtros = encodeURIComponent(JSON.stringify({ label: [`${ROTULO_REPLICA}=${servico}`] }));
    return this.requisitar('GET', `/containers/json?all=true&filters=${filtros}`);
  }

  /**
   * Cria e inicia mais um container do serviço, a partir do original: mesma imagem, ambiente, healthcheck,
   * limites e driver de log. Entra na rede com o nome do serviço como apelido (alias): o DNS do Docker passa a
   * responder os dois endereços, e é assim que o Prometheus encontra a réplica. Não publica portas no host
   * (a do original já está em uso); o trabalho chega pela fila do RabbitMQ. Os rótulos do compose fazem o
   * `docker compose down` remover a réplica junto com o resto.
   */
  async criarReplica(servico: string, numero: number): Promise<string> {
    const base = await this.inspecionar(servico);
    const rede = Object.keys(base.NetworkSettings.Networks)[0];
    if (!rede) throw new Error(`${servico} não está em nenhuma rede`);
    const nome = `${servico}-replica-${numero}`;
    const criado = await this.requisitar<{ Id: string }>('POST', `/containers/create?name=${encodeURIComponent(nome)}`, {
      Image: base.Config.Image,
      Env: base.Config.Env,
      Cmd: base.Config.Cmd,
      Entrypoint: base.Config.Entrypoint,
      WorkingDir: base.Config.WorkingDir,
      User: base.Config.User,
      Healthcheck: base.Config.Healthcheck,
      ExposedPorts: base.Config.ExposedPorts,
      Labels: {
        ...base.Config.Labels,
        [ROTULO_NUMERO]: String(numero + 1),
        [ROTULO_REPLICA]: servico,
      },
      HostConfig: {
        NanoCpus: base.HostConfig.NanoCpus,
        Memory: base.HostConfig.Memory,
        LogConfig: base.HostConfig.LogConfig,
        RestartPolicy: { Name: 'no' },
      },
      NetworkingConfig: { EndpointsConfig: { [rede]: { Aliases: [servico] } } },
    });
    await this.requisitar('POST', `/containers/${criado.Id}/start`);
    return nome;
  }

  /** Para com SIGTERM (o serviço fecha a conexão com o broker e devolve as mensagens não confirmadas) e remove. */
  async removerReplica(id: string): Promise<void> {
    await this.requisitar('POST', `/containers/${id}/stop?t=15`).catch((erro: unknown) => {
      if (!(erro instanceof ErroDocker && erro.status === 304)) throw erro;
    });
    await this.requisitar('DELETE', `/containers/${id}?force=true`);
  }
}

function extrairMensagem(texto: string): string {
  try {
    return (JSON.parse(texto) as { message?: string }).message ?? texto;
  } catch {
    return texto;
  }
}

export const nomeDoContainer = (c: Container) => (c.Names[0] ?? c.Id).replace(/^\//, '');
export const servicoDoContainer = (c: Container) => c.Labels[ROTULO_SERVICO] ?? nomeDoContainer(c);
