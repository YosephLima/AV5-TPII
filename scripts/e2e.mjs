// Teste de ponta a ponta com a plataforma no ar (docker compose up -d). Só usa o Node, então roda igual no
// Windows (PowerShell) e no Ubuntu:  npm run e2e
//
// Percorre o fluxo que o enunciado pede para verificar: a recomendação é processada, os profissionais são
// consultados via RabbitMQ, o projeto é registrado no serviço de projetos e as notificações são enviadas.
// Depois confere a observabilidade da AV5: /metrics de cada serviço, o trace da recomendação no Jaeger
// atravessando os serviços, os logs no Loki com o id de correlação, o Prometheus e a governança.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://localhost:3000';
const PROJETOS = process.env.PROJETOS_URL ?? 'http://localhost:3002';
const NOTIFICACOES = process.env.NOTIFICACOES_URL ?? 'http://localhost:3003';
const MQ = process.env.MQ_URL ?? 'http://localhost:15672';
const PROMETHEUS = process.env.PROMETHEUS_URL ?? 'http://localhost:9090';
const JAEGER = process.env.JAEGER_URL ?? 'http://localhost:16686';
const LOKI = process.env.LOKI_URL ?? 'http://localhost:3100';
const GOVERNANCA = process.env.GOVERNANCA_URL ?? 'http://localhost:3004';
const SERVICOS = { 'cinebridge-api': 3000, 'cinebridge-profissionais': 3001, 'cinebridge-projetos': 3002, 'cinebridge-notificacoes': 3003 };

let falhas = 0;
const ok = (mensagem) => console.log(`  ok    ${mensagem}`);
const falha = (mensagem) => {
  falhas++;
  console.log(`  FALHA ${mensagem}`);
};
const conferir = (condicao, mensagem) => (condicao ? ok(mensagem) : falha(mensagem));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function json(url, opcoes = {}) {
  const resposta = await fetch(url, {
    ...opcoes,
    headers: { 'content-type': 'application/json', ...opcoes.headers },
    body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
  });
  const texto = await resposta.text();
  return { status: resposta.status, corpo: texto ? JSON.parse(texto) : null, cabecalhos: resposta.headers };
}

const post = (url, corpo) => json(url, { method: 'POST', corpo });
const exemplo = (nome) => JSON.parse(readFileSync(new URL(`../exemplos/${nome}.json`, import.meta.url), 'utf8'));
const autorizacaoMq = { authorization: `Basic ${Buffer.from('guest:guest').toString('base64')}` };

/** Os consumidores processam em segundo plano; espera até a condição valer ou o tempo acabar. */
async function ate(condicao, ms = 10_000) {
  const limite = Date.now() + ms;
  for (;;) {
    const valor = await condicao();
    if (valor || Date.now() > limite) return valor;
    await esperar(300);
  }
}

/** Mensagens em cada fila de descartadas, para acusar só as que esta execução gerar. */
async function descartadas() {
  try {
    const { corpo } = await json(`${MQ}/api/queues`, { headers: autorizacaoMq });
    return Object.fromEntries(corpo.filter((f) => f.name.endsWith('.descartadas')).map((f) => [f.name, f.messages]));
  } catch {
    return undefined;
  }
}
const descartadasAntes = (await descartadas()) ?? {};

console.log('1. Saúde dos serviços (banco e RabbitMQ)');
for (const [nome, porta] of Object.entries(SERVICOS)) {
  try {
    const { status, corpo } = await json(`http://localhost:${porta}/health`);
    conferir(status === 200, `${nome}: ${JSON.stringify(corpo)}`);
  } catch {
    falha(`${nome} não responde em localhost:${porta}. A plataforma está no ar? (docker compose up -d)`);
  }
}
if (falhas > 0) process.exit(1);

console.log('2. Recomendação pela api (profissionais consultados pela fila consulta-profissionais)');
// O teste abre o trace ele mesmo (cabeçalho traceparent com a flag de amostrado): a api continua esse trace
// mesmo que a governança tenha reduzido a amostragem, então ele sempre chega ao Jaeger.
const traceId = randomBytes(16).toString('hex');
const recomendacao = await json(`${API}/recomendacoes`, {
  method: 'POST',
  corpo: exemplo('documentario'),
  headers: { traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` },
});
conferir(recomendacao.status === 200, `POST /recomendacoes respondeu ${recomendacao.status}`);
conferir(recomendacao.cabecalhos.get('x-trace-id') === traceId, `a api continuou o trace ${traceId} (cabeçalho x-trace-id)`);
const { projetoId, equipe } = recomendacao.corpo;
const papeis = equipe.membros.map((m) => m.papel);
conferir(papeis.length > 0, `equipe com ${papeis.length} papéis: ${equipe.membros.map((m) => m.profissional.nome).join(', ')}`);
console.log(`        projeto ${projetoId}`);

console.log('3. Projeto registrado no serviço de projetos (fila consulta-projetos)');
const registrado = await json(`${PROJETOS}/projetos/${projetoId}`);
conferir(registrado.corpo?.status === 'em_formacao', `cinebridge-projetos conhece o projeto: ${registrado.corpo?.status}`);

console.log('4. Fluxo do produtor: uma recusa e depois todos aceitam');
const recusa = await post(`${API}/projetos/${projetoId}/convites`, { papel: papeis[0], aceito: false });
const substituto = recusa.corpo.equipe.membros.find((m) => m.papel === papeis[0]).profissional;
conferir(substituto.id !== equipe.membros[0].profissional.id, `${papeis[0]} recusado, substituído por ${substituto.nome}`);
let ultima;
for (const papel of papeis) ultima = await post(`${API}/projetos/${projetoId}/convites`, { papel, aceito: true });
conferir(ultima.corpo.equipe.status === 'formada', 'equipe formada');
const formado = await json(`${PROJETOS}/projetos/${projetoId}`);
conferir(formado.corpo.status === 'equipe_formada', `composição final no serviço de projetos (${formado.corpo.equipe?.length} membros)`);

console.log('5. Produtor finaliza o projeto (evento projeto_finalizado em eventos-projetos)');
const finalizado = await post(`${PROJETOS}/projetos/${projetoId}/finalizar`, {
  metricas: { espectadores: 1500, festivais: 2 },
  resultados: 'Estreia em festival',
});
conferir(finalizado.corpo?.status === 'finalizado', `projeto ${finalizado.corpo?.status}`);

console.log('6. Notificações enviadas (filas eventos-recomendacao e eventos-projetos)');
// Os eventos são processados em paralelo e em segundo plano: espera até todos os tipos chegarem (ou o tempo acabar).
const TIPOS = ['recomendacao_gerada', 'convite_enviado', 'convite_recusado', 'convite_aceito', 'equipe_formada', 'projeto_criado', 'projeto_atualizado', 'projeto_finalizado'];
let tipos = new Set();
await ate(async () => {
  const { corpo } = await json(`${NOTIFICACOES}/notificacoes?projetoId=${projetoId}&limite=500`);
  tipos = new Set(corpo.map((n) => n.tipoEvento));
  return TIPOS.every((t) => tipos.has(t));
}, 20_000);
for (const tipo of TIPOS) conferir(tipos.has(tipo), `notificação de ${tipo}`);
if (!TIPOS.every((t) => tipos.has(t))) console.log(`        (projeto ${projetoId}; confira em ${NOTIFICACOES}/notificacoes?projetoId=${projetoId})`);

console.log('7. Filas no RabbitMQ (painel em http://localhost:15672)');
try {
  const filas = await ate(async () => {
    const { corpo } = await json(`${MQ}/api/queues`, { headers: autorizacaoMq });
    const pendentes = corpo.filter((f) => !f.exclusive && f.messages > 0 && !f.name.endsWith('.descartadas'));
    return pendentes.length === 0 ? corpo : undefined;
  });
  const duraveis = (filas ?? []).filter((f) => f.durable).map((f) => f.name);
  for (const nome of ['consulta-profissionais', 'consulta-projetos', 'eventos-projetos', 'eventos-recomendacao']) {
    conferir(duraveis.includes(nome), `fila durável ${nome}`);
  }
  // Pedidos que expiraram antes (um serviço fora do ar, por exemplo) ficam lá de propósito; aqui só contam os novos.
  const novas = Object.entries((await descartadas()) ?? {}).filter(([nome, n]) => n > (descartadasAntes[nome] ?? 0));
  conferir(novas.length === 0, `nenhuma mensagem nova nas filas de descartadas${novas.length ? `: ${novas.map(([n]) => n)}` : ''}`);
} catch {
  falha('painel do RabbitMQ indisponível em localhost:15672');
}

console.log('8. Métricas: /metrics de cada serviço e coleta pelo Prometheus');
const METRICAS = {
  'cinebridge-api': ['http_requisicoes_total', 'cinebridge_recomendacao_duracao_segundos', 'cinebridge_cache_leituras_total'],
  'cinebridge-profissionais': ['http_requisicoes_total', 'cinebridge_profissionais_total'],
  'cinebridge-projetos': ['http_requisicoes_total', 'cinebridge_receita_potencial_reais'],
  'cinebridge-notificacoes': ['http_requisicoes_total', 'cinebridge_notificacoes_total'],
  'cinebridge-governanca': ['cinebridge_governanca_estado', 'cinebridge_container_cpu_percentual'],
};
const portas = { ...SERVICOS, 'cinebridge-governanca': 3004 };
for (const [nome, metricas] of Object.entries(METRICAS)) {
  try {
    const texto = await (await fetch(`http://localhost:${portas[nome]}/metrics`)).text();
    const faltando = metricas.filter((m) => !texto.includes(`${m}`));
    conferir(faltando.length === 0, `${nome}/metrics${faltando.length ? ` sem ${faltando.join(', ')}` : `: ${metricas.join(', ')}`}`);
  } catch {
    falha(`${nome}/metrics não responde`);
  }
}
try {
  // O Prometheus coleta a cada 15 s: um serviço que acabou de subir aparece fora até a próxima coleta.
  const lerAlvos = async () => (await json(`${PROMETHEUS}/api/v1/targets?state=active`)).corpo.data.activeTargets;
  const alvos = (await ate(async () => {
    const lidos = await lerAlvos();
    return lidos.every((a) => a.health === 'up') ? lidos : undefined;
  }, 30_000)) ?? (await lerAlvos());
  const fora = alvos.filter((a) => a.health !== 'up').map((a) => a.labels.servico ?? a.labels.instance);
  const servicos = new Set(alvos.filter((a) => a.labels.job === 'cinebridge').map((a) => a.labels.servico));
  conferir(servicos.size === 5, `Prometheus coleta os ${servicos.size} serviços da plataforma`);
  conferir(fora.length === 0, `todos os ${alvos.length} alvos do Prometheus no ar${fora.length ? ` (fora: ${fora.join(', ')})` : ''}`);
} catch {
  falha(`Prometheus indisponível em ${PROMETHEUS}`);
}

console.log('9. Trace distribuído no Jaeger (HTTP e RabbitMQ)');
try {
  // Os spans saem em lotes a cada poucos segundos.
  const servicosNoTrace = await ate(async () => {
    const { status, corpo } = await json(`${JAEGER}/api/traces/${traceId}`);
    if (status !== 200 || !corpo?.data?.length) return undefined;
    const nomes = new Set(Object.values(corpo.data[0].processes).map((p) => p.serviceName));
    return nomes.size >= 3 ? nomes : undefined;
  }, 30_000);
  conferir(servicosNoTrace !== undefined, `trace ${traceId} no Jaeger: ${[...(servicosNoTrace ?? [])].join(', ')}`);
  conferir(servicosNoTrace?.has('cinebridge-profissionais'), 'o trace atravessa a fila até cinebridge-profissionais');
} catch {
  falha(`Jaeger indisponível em ${JAEGER}`);
}

console.log('10. Logs no Loki e governança');
let nivelLog = 'info';
try {
  const { status, corpo } = await json(`${GOVERNANCA}/estado`);
  nivelLog = corpo?.desejado?.nivelLog ?? nivelLog;
  conferir(status === 200, `governança no ar, estado desejado versão ${corpo?.desejado?.versao} (nível de log ${nivelLog}, amostragem ${corpo?.desejado?.amostragemTraces})`);
} catch {
  falha(`governança não responde em ${GOVERNANCA}`);
}
try {
  const consultar = async (consulta, minutos = 10) => {
    const parametros = new URLSearchParams({ query: consulta, start: `${(Date.now() - minutos * 60_000) * 1e6}`, limit: '50' });
    const { corpo } = await json(`${LOKI}/loki/api/v1/query_range?${parametros}`);
    return corpo?.data?.result ?? [];
  };
  const comLogs = await ate(async () => {
    const fluxos = await consultar('sum by (servico) (count_over_time({projeto="cinebridge"}[10m]))');
    return fluxos.length >= 5 ? fluxos : undefined;
  }, 20_000);
  conferir(comLogs !== undefined, `logs de ${comLogs?.length ?? 0} serviços no Loki`);
  if (nivelLog === 'info' || nivelLog === 'debug') {
    const correlatos = await ate(async () => {
      const fluxos = await consultar(`{projeto="cinebridge"} | correlacao="${traceId}"`);
      return fluxos.length > 0 ? fluxos : undefined;
    }, 20_000);
    const servicos = new Set((correlatos ?? []).map((f) => f.stream.servico));
    conferir(servicos.size > 0, `logs com correlacao=${traceId.slice(0, 8)}...: ${[...servicos].join(', ')}`);
  } else {
    ok(`busca por correlação pulada: a governança subiu o nível de log para ${nivelLog} (regra de volume)`);
  }
} catch {
  falha(`Loki indisponível em ${LOKI}`);
}

console.log(falhas === 0 ? '\nTudo certo.' : `\n${falhas} verificação(ões) falharam.`);
process.exit(falhas === 0 ? 0 : 1);
