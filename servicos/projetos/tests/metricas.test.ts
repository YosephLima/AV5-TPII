import type { RegistroProjeto } from '@cinebridge/comum';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { GestaoProjetos } from '../src/GestaoProjetos';
import { registrarMetricasProjetos } from '../src/metricas';
import { RepositorioEmMemoria } from '../src/Repositorio';

const registro = (id: string, tipo: string, custoEstimado: number): RegistroProjeto => ({
  id,
  tipo,
  nome: `Projeto ${id}`,
  produtor: 'produtora@exemplo.com',
  orcamento: 100_000,
  prazo: '2027-03-30',
  custoEstimado,
  solicitacao: {},
});

async function serie(metricas: Registry, nome: string): Promise<number | undefined> {
  const linha = (await metricas.metrics()).split('\n').find((l) => l.startsWith(`${nome} `));
  return linha === undefined ? undefined : Number(linha.split(' ').at(-1));
}

describe('métricas de domínio dos projetos', () => {
  it('projetos ativos por gênero, receita potencial e tempo de formação de equipe', async () => {
    const metricas = new Registry();
    const repositorio = new RepositorioEmMemoria();
    const medidas = registrarMetricasProjetos(metricas, repositorio, 0.1);
    const gestao = new GestaoProjetos(repositorio, async () => undefined, medidas);

    await gestao.registrar(registro('a', 'documentario', 40_000));
    await gestao.registrar(registro('b', 'animacao', 80_000));
    await gestao.formarEquipe('b', [{ papel: 'DIRETOR', profissionalId: 'p1', nome: 'Ana', precoMedio: 30_000 }]);

    expect(await serie(metricas, 'cinebridge_projetos_ativos{genero="documentario"}')).toBe(1);
    expect(await serie(metricas, 'cinebridge_projetos{genero="animacao",status="equipe_formada"}')).toBe(1);
    expect(await serie(metricas, 'cinebridge_receita_potencial_reais{genero="documentario",situacao="em_negociacao"}')).toBe(4_000);
    expect(await serie(metricas, 'cinebridge_receita_potencial_reais{genero="animacao",situacao="contratada"}')).toBe(3_000);
    expect(await serie(metricas, 'cinebridge_formacao_equipe_segundos_count{genero="animacao"}')).toBe(1);
  });
});
