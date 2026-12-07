import { ESTADO_INICIAL } from '@cinebridge/comum';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { ArmazemCache } from '../src/decoradores/CacheDecorator';
import { Papel } from '../src/dominio/Papel';
import { SimilaridadeCosseno } from '../src/estrategias/SimilaridadeCosseno';
import { ESTRATEGIA_PADRAO, medirCache, seguirEstadoApi } from '../src/observabilidade/governanca';
import { InstrumentacaoRecomendacao } from '../src/observabilidade/InstrumentacaoRecomendacao';
import { ObservadorMetricas } from '../src/observabilidade/ObservadorMetricas';
import { criarProjeto, sistemaDeTeste } from './fixtures';

/** O valor de uma série no texto do /metrics, ou undefined. */
async function valor(registro: Registry, serie: string): Promise<number | undefined> {
  const linha = (await registro.metrics()).split('\n').find((l) => l.startsWith(`${serie} `));
  return linha === undefined ? undefined : Number(linha.split(' ').at(-1));
}

describe('ArmazemCache reconfigurável (governança, regra 2)', () => {
  it('muda validade e capacidade com o sistema rodando; capacidade menor descarta as mais antigas', () => {
    const cache = new ArmazemCache({ capacidade: 3 });
    for (const chave of ['a', 'b', 'c']) cache.gravar(chave, new Map());
    cache.reconfigurar({ capacidade: 1, validadeMs: 1000 });
    expect(cache.configuracao).toEqual({ capacidade: 1, validadeMs: 1000 });
    expect(cache.tamanho).toBe(1);
    expect(cache.ler('c')).toBeDefined();
    expect(cache.ler('a')).toBeUndefined();
  });

  it('recusa limites inválidos', () => {
    expect(() => new ArmazemCache().reconfigurar({ capacidade: 0 })).toThrow(RangeError);
  });

  it('cada leitura alimenta o contador de acertos e falhas', async () => {
    const registro = new Registry();
    const cache = new ArmazemCache({ aoLer: medirCache(registro) });
    cache.gravar('x', new Map());
    cache.ler('x');
    cache.ler('y');
    expect(await valor(registro, 'cinebridge_cache_leituras_total{resultado="acerto"}')).toBe(1);
    expect(await valor(registro, 'cinebridge_cache_leituras_total{resultado="falha"}')).toBe(1);
  });
});

describe('InstrumentacaoRecomendacao', () => {
  it('mede cada execução por estratégia', async () => {
    const registro = new Registry();
    const instrumentacao = new InstrumentacaoRecomendacao(registro);
    const { sistema } = sistemaDeTeste({ medir: instrumentacao.medir });
    await sistema.executarRecomendacao(criarProjeto());
    expect(await valor(registro, 'cinebridge_recomendacao_duracao_segundos_count{estrategia="documentario"}')).toBe(1);
  });

  it('a lentidão simulada atinge o recomendador principal e poupa a estratégia rápida', async () => {
    const instrumentacao = new InstrumentacaoRecomendacao(new Registry(), ['orcamento']);
    instrumentacao.simular({ atrasoMs: 60, estrategias: [] });
    const projeto = criarProjeto();
    const tempo = async (estrategia: string) => {
      const inicio = performance.now();
      await instrumentacao.medir(estrategia, projeto, async () => 'ok');
      return performance.now() - inicio;
    };
    expect(await tempo('documentario')).toBeGreaterThanOrEqual(55);
    expect(await tempo('orcamento')).toBeLessThan(30);
  });
});

describe('ObservadorMetricas', () => {
  it('conta recomendações, convites e equipes formadas a partir dos eventos do sistema', async () => {
    const registro = new Registry();
    const { sistema } = sistemaDeTeste();
    sistema.adicionarObservador(new ObservadorMetricas(registro, (evento) => sistema.estrategiaPara(evento.projeto).nome));

    const projeto = criarProjeto();
    const equipe = await sistema.executarRecomendacao(projeto);
    await sistema.responderConvite(projeto, Papel.DIRETOR, false);
    for (const membro of equipe.membros) await sistema.responderConvite(projeto, membro.papel, true);

    expect(await valor(registro, 'cinebridge_recomendacoes_total{estrategia="documentario",genero="documentario"}')).toBe(1);
    expect(await valor(registro, 'cinebridge_convites_total{resposta="recusado"}')).toBe(1);
    expect(await valor(registro, 'cinebridge_convites_total{resposta="aceito"}')).toBe(equipe.membros.length);
    expect(await valor(registro, 'cinebridge_equipes_formadas_total{genero="documentario"}')).toBe(1);
    expect(await valor(registro, 'cinebridge_recomendacao_compatibilidade_count{estrategia="documentario"}')).toBe(1);
  });
});

describe('seguirEstadoApi', () => {
  it('aplica a estratégia e o cache do estado desejado, e null volta ao recomendador de cada fábrica', async () => {
    const registro = new Registry();
    const cache = new ArmazemCache();
    const { sistema } = sistemaDeTeste({ cache });
    const aplicar = seguirEstadoApi(registro, sistema, cache);

    aplicar({ ...ESTADO_INICIAL, versao: 1, estrategia: 'orcamento', cache: { validadeMs: 60_000, capacidade: 50 } });
    expect(sistema.estrategiaPara(criarProjeto()).nome).toBe('orcamento');
    expect(cache.configuracao).toEqual({ validadeMs: 60_000, capacidade: 50 });
    expect(await valor(registro, 'cinebridge_estrategia_ativa{estrategia="orcamento"}')).toBe(1);

    aplicar({ ...ESTADO_INICIAL, versao: 2 });
    expect(sistema.estrategiaPara(criarProjeto()).nome).toBe('documentario');
    expect(await valor(registro, `cinebridge_estrategia_ativa{estrategia="${ESTRATEGIA_PADRAO}"}`)).toBe(1);
  });

  it('a escolha explícita do produtor continua valendo sobre a da governança', () => {
    const cache = new ArmazemCache();
    const { sistema } = sistemaDeTeste({ cache });
    seguirEstadoApi(new Registry(), sistema, cache)({ ...ESTADO_INICIAL, versao: 1, estrategia: 'orcamento' });
    const projeto = criarProjeto({ estrategia: new SimilaridadeCosseno() });
    expect(sistema.estrategiaPara(projeto).nome).toBe('cosseno');
  });
});
