// Gerador de carga para ver os painéis e a governança agindo. Só usa o Node, então roda igual no Windows
// (PowerShell) e no Ubuntu:
//   npm run carga -- <cenario> [segundos] [concorrencia]
//
// Cenários:
//   negocio   recomendações dos quatro gêneros, convites aceitos e recusados, equipes formadas (painel de negócio)
//   repetido  sempre os mesmos pedidos: o cache acerta quase tudo (governança reduz a validade, regra 2)
//   variado   cada pedido com outro orçamento: o cache quase nunca acerta (governança aumenta validade e capacidade)
//   cpu       muitas consultas de profissionais em paralelo: o serviço de profissionais passa de 70% da CPU
//             (governança sobe réplicas, regra 3)
//   lento     recomendações com 2,5 s de lentidão simulada no recomendador principal (governança troca para a
//             estratégia rápida, regra 1). Desliga a simulação ao terminar.

import { readFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://localhost:3000';
const [cenario = 'negocio', segundos = '300', concorrencia = '4'] = process.argv.slice(2);
const CENARIOS = ['negocio', 'repetido', 'variado', 'cpu', 'lento'];
if (!CENARIOS.includes(cenario)) {
  console.error(`Cenário desconhecido: ${cenario}. Use um destes: ${CENARIOS.join(', ')}`);
  process.exit(1);
}

const exemplos = ['documentario', 'animacao', 'publicitario-modelo', 'ficcao-pilha'].map((nome) =>
  JSON.parse(readFileSync(new URL(`../exemplos/${nome}.json`, import.meta.url), 'utf8')),
);
const sortear = (lista) => lista[Math.floor(Math.random() * lista.length)];

async function pedir(metodo, caminho, corpo) {
  const resposta = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: corpo === undefined ? {} : { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const texto = await resposta.text();
  return { status: resposta.status, corpo: texto ? JSON.parse(texto) : null };
}

const contagem = { ok: 0, erro: 0 };
const registrar = ({ status }) => (status < 400 ? contagem.ok++ : contagem.erro++);

async function recomendar(corpo) {
  const resposta = await pedir('POST', '/recomendacoes', corpo);
  registrar(resposta);
  return resposta;
}

/** Recomenda e responde os convites: às vezes recusa um (substituição), às vezes forma a equipe toda. */
async function fluxoDeNegocio() {
  const corpo = { ...sortear(exemplos), produtor: `produtora${Math.floor(Math.random() * 20)}@exemplo.com` };
  const { corpo: recomendacao } = await recomendar(corpo);
  if (!recomendacao?.projetoId) return;
  const papeis = recomendacao.equipe.membros.map((m) => m.papel);
  if (Math.random() < 0.3) registrar(await pedir('POST', `/projetos/${recomendacao.projetoId}/convites`, { papel: papeis[0], aceito: false }));
  if (Math.random() < 0.6) {
    for (const papel of papeis) registrar(await pedir('POST', `/projetos/${recomendacao.projetoId}/convites`, { papel, aceito: true }));
  }
}

const passos = {
  negocio: fluxoDeNegocio,
  repetido: () => recomendar(exemplos[0]),
  variado: () => recomendar({ ...sortear(exemplos), orcamento: 150_000 + Math.floor(Math.random() * 1_000_000) }),
  cpu: async () => registrar(await pedir('GET', '/profissionais')),
  lento: () => recomendar(sortear(exemplos)),
};

if (cenario === 'lento') {
  await pedir('POST', '/admin/simulacao', { atrasoMs: 2500 });
  console.log('Lentidão simulada de 2,5 s ligada no recomendador principal (a estratégia rápida não é afetada).');
}

const fim = Date.now() + Number(segundos) * 1000;
console.log(`Cenário ${cenario} por ${segundos} s, ${concorrencia} em paralelo, contra ${API}`);
const relatorio = setInterval(async () => {
  const estado = await pedir('GET', '/admin/estado').catch(() => ({ corpo: {} }));
  const { estrategiaGlobal, cache } = estado.corpo ?? {};
  console.log(
    `${new Date().toLocaleTimeString()}  ok ${contagem.ok}  erros ${contagem.erro}  estratégia ${estrategiaGlobal ?? 'padrão'}` +
      (cache ? `  cache ${cache.entradas}/${cache.capacidade}, validade ${cache.validadeMs / 1000} s` : ''),
  );
}, 10_000);

await Promise.all(
  Array.from({ length: Number(concorrencia) }, async () => {
    while (Date.now() < fim) {
      try {
        await passos[cenario]();
      } catch {
        contagem.erro++;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }),
);
clearInterval(relatorio);
if (cenario === 'lento') await pedir('POST', '/admin/simulacao', { atrasoMs: 0 });
console.log(`Fim: ${contagem.ok} pedidos atendidos, ${contagem.erro} com erro.`);
