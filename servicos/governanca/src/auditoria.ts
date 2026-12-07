import { appendFile, readFile } from 'node:fs/promises';
import type { Logger } from 'pino';
import { Counter, type Registry } from 'prom-client';

export interface RegistroAuditoria {
  timestamp: string;
  acao: string;
  resultado: 'ok' | 'falha';
  motivo: string;
  servico?: string;
  de?: unknown;
  para?: unknown;
  erro?: string;
}

/**
 * Log de auditoria das decisões autônomas: cada ação vai para um arquivo JSON Lines no volume da governança
 * (consultável em GET /auditoria), para o log estruturado (no Loki, com `tipo=auditoria`, de onde o Grafana
 * tira as anotações do painel "Evolução Dinâmica") e para um contador no Prometheus.
 */
export class Auditoria {
  private readonly contador: Counter;

  constructor(
    private readonly arquivo: string | undefined,
    private readonly logger: Logger,
    registro: Registry,
  ) {
    this.contador = new Counter({
      name: 'cinebridge_governanca_acoes_total',
      help: 'Ações autônomas executadas pela governança',
      labelNames: ['acao', 'resultado'],
      registers: [registro],
    });
  }

  async registrar(entrada: Omit<RegistroAuditoria, 'timestamp'>): Promise<RegistroAuditoria> {
    const registro = { timestamp: new Date().toISOString(), ...entrada };
    this.contador.inc({ acao: registro.acao, resultado: registro.resultado });
    const { motivo, ...resto } = registro;
    this.logger[registro.resultado === 'ok' ? 'warn' : 'error']({ tipo: 'auditoria', ...resto }, motivo);
    if (this.arquivo) await appendFile(this.arquivo, `${JSON.stringify(registro)}\n`).catch((erro: unknown) => this.logger.error({ err: erro }, 'Falha ao gravar a auditoria'));
    return registro;
  }

  async ultimas(limite = 100): Promise<RegistroAuditoria[]> {
    if (!this.arquivo) return [];
    const texto = await readFile(this.arquivo, 'utf8').catch(() => '');
    return texto
      .split('\n')
      .filter(Boolean)
      .slice(-limite)
      .map((linha) => JSON.parse(linha) as RegistroAuditoria)
      .reverse();
  }
}
