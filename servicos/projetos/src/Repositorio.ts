import type { ProjetoDTO, StatusProjeto } from '@cinebridge/comum';

export interface FiltroProjetos {
  status?: StatusProjeto;
  produtor?: string;
}

/** Totais por tipo e status, para as métricas: o banco agrega, sem trazer os projetos para a memória. */
export interface ResumoProjetos {
  tipo: string;
  status: StatusProjeto;
  total: number;
  /** Soma do custo estimado dos projetos. */
  custoEstimado: number;
  /** Soma do preço médio dos membros das equipes formadas. */
  custoEquipes: number;
}

/** Guarda os projetos no projetos-db. A regra de negócio fica na GestaoProjetos. */
export interface RepositorioProjetos {
  buscar(id: string): Promise<ProjetoDTO | undefined>;
  listar(filtro?: FiltroProjetos): Promise<ProjetoDTO[]>;
  resumir(): Promise<ResumoProjetos[]>;
  /** Cria ou substitui. Datas de criação e atualização ficam por conta do repositório. */
  salvar(projeto: ProjetoDTO): Promise<ProjetoDTO>;
  verificar(): Promise<void>;
}

export class RepositorioEmMemoria implements RepositorioProjetos {
  private readonly projetos = new Map<string, ProjetoDTO>();

  async buscar(id: string): Promise<ProjetoDTO | undefined> {
    const projeto = this.projetos.get(id);
    return projeto && structuredClone(projeto);
  }

  async listar(filtro: FiltroProjetos = {}): Promise<ProjetoDTO[]> {
    return [...this.projetos.values()]
      .filter((p) => (!filtro.status || p.status === filtro.status) && (!filtro.produtor || p.produtor === filtro.produtor))
      .map((p) => structuredClone(p));
  }

  async resumir(): Promise<ResumoProjetos[]> {
    const grupos = new Map<string, ResumoProjetos>();
    for (const p of this.projetos.values()) {
      const chave = `${p.tipo}|${p.status}`;
      const grupo = grupos.get(chave) ?? { tipo: p.tipo, status: p.status, total: 0, custoEstimado: 0, custoEquipes: 0 };
      grupo.total += 1;
      grupo.custoEstimado += p.custoEstimado;
      grupo.custoEquipes += (p.equipe ?? []).reduce((soma, m) => soma + m.precoMedio, 0);
      grupos.set(chave, grupo);
    }
    return [...grupos.values()];
  }

  async salvar(projeto: ProjetoDTO): Promise<ProjetoDTO> {
    const agora = new Date().toISOString();
    const anterior = this.projetos.get(projeto.id);
    const salvo = { ...structuredClone(projeto), criadoEm: anterior?.criadoEm ?? agora, atualizadoEm: agora };
    this.projetos.set(projeto.id, salvo);
    return structuredClone(salvo);
  }

  async verificar(): Promise<void> {}
}
