# cinebridge: plataforma em microsserviços observável e autônoma (AV5)

O produtor descreve um projeto audiovisual (tipo, orçamento, data de entrega e os serviços de que precisa) e a plataforma devolve a equipe recomendada, com um profissional para cada papel técnico e alternativas para cada um. O produtor responde aos convites, troca quem quiser e acompanha o projeto até a finalização, com e-mails e mensagens internas a cada passo.

## O que a AV5 acrescentou

Sobre os quatro microsserviços da AV4 (cada um com o seu PostgreSQL, conversando pelo RabbitMQ):

- **Os três pilares da observabilidade em todos os serviços:** métricas Prometheus em `/metrics` (HTTP e de domínio), logs JSON com id de correlação e traces OpenTelemetry propagados por HTTP e pelas mensagens do RabbitMQ. Uma recomendação vira um único trace pelos quatro serviços.
- **Stack de observabilidade no compose:** Prometheus, Grafana, Loki (com o coletor Alloy) e Jaeger, com dados em volumes.
- **Três painéis no Grafana:** Saúde Operacional, Inteligência de Negócio e Evolução Dinâmica.
- **Governança autônoma (`cinebridge-governanca`):** lê o Prometheus e, sem intervenção humana, troca a estratégia de recomendação quando ela fica lenta, ajusta o cache pela taxa de acerto, cria e remove réplicas conforme a CPU e reage ao volume de logs e traces, registrando cada ação numa auditoria.

Fundamentos, métricas, regras e decisões de projeto estão em [`docs/AV5.md`](docs/AV5.md); microsserviços e filas, em [`docs/AV4.md`](docs/AV4.md); o diagrama de implantação, em [`diagramas/diagrama-av5.puml`](diagramas/diagrama-av5.puml).

## Padrões aplicados

| Padrão | Etapa | Para que serve aqui | Onde |
|---|---|---|---|
| Strategy | AV1 | Algoritmos de recomendação intercambiáveis | `servicos/api/src/estrategias/` |
| Template Method | AV1 | Etapas fixas da montagem da equipe | `servicos/api/src/orquestracao/` |
| Observer | AV1, AV4, AV5 | Eventos da recomendação; alertas a partir das filas; métricas de negócio contadas pelos eventos | `servicos/api/src/observadores/`, `servicos/notificacoes/src/`, `servicos/api/src/observabilidade/ObservadorMetricas.ts` |
| Visitor | AV1 | Validação, compatibilidade e relatório | `servicos/api/src/visitantes/` |
| Prototype | AV2 | Projetos criados a partir de modelos prontos | `servicos/api/src/prototipos/` |
| Factory Method e Abstract Factory | AV2 | Cada tipo de projeto cria a sua família de componentes | `servicos/api/src/fabricas/` |
| Adapter | AV3, AV4 | Provedores externos; o serviço de profissionais visto pela fila | `servicos/api/src/adaptadores/` |
| Composite | AV3 | Projeto como árvore de pacotes e serviços | `servicos/api/src/servicos/` |
| Decorator | AV3, AV5 | Cache, auditoria e compressão em volta da recomendação; rastreamento em volta do transporte de mensagens | `servicos/api/src/decoradores/`, `pacotes/comum/src/observabilidade/TransporteRastreado.ts` |

## Como executar

Requisitos: **Docker Desktop** no Windows 10 ou superior, ou **Docker Engine com o plugin Compose** no Ubuntu 24.04 ou superior (confira com `docker compose version`). Na raiz do repositório:

```bash
docker compose up -d --build     # constrói as imagens e sobe os 15 containers
docker compose ps                # os serviços ficam healthy em cerca de 1 minuto
```

Na primeira subida, cada serviço aplica as migrations do seu banco e o de profissionais cadastra os profissionais de demonstração.

| Endereço | O quê |
|---|---|
| http://localhost:3000 | cinebridge-api (ponto de entrada); 3001 a 3003 são profissionais, projetos e notificações |
| http://localhost:3004/estado | cinebridge-governanca: estado desejado e últimas leituras (`/auditoria` para as ações) |
| http://localhost:3030 | **Grafana**, com os três painéis (abrem sem login; para o Explore, Sign in com `admin`/`admin`) |
| http://localhost:9090 | Prometheus: alvos (Status, Targets), consultas e alertas |
| http://localhost:16686 | Jaeger: traces de cada requisição |
| http://localhost:15672 | RabbitMQ (`guest`/`guest`): filas, taxas de entrega, mensagens descartadas |
| localhost:5432 a 5435 | Bancos de profissionais, projetos, recomendações e notificações (`cinebridge`/`cinebridge`) |

O Loki (3100) não tem interface própria: os logs são vistos no Grafana. Para parar: `docker compose down` (mantém dados, métricas, logs e traces; as réplicas criadas pela governança também saem) ou `docker compose down -v` (apaga tudo).

### Teste de ponta a ponta

Com a plataforma no ar e o Node.js 24 instalado, `npm run e2e` (ou `node scripts/e2e.mjs`) percorre o fluxo inteiro (recomendação, convites, projeto finalizado, notificações, filas) e depois confere a observabilidade: o `/metrics` de cada serviço, os alvos do Prometheus, o trace da recomendação no Jaeger, os logs dele no Loki e o estado da governança.

## Observabilidade e governança

### Os painéis

Em http://localhost:3030 (Dashboards, pasta cinebridge):

| Painel | O que mostra |
|---|---|
| **Saúde Operacional** (tela inicial) | Latência p50, p90 e p99, erros e requisições por serviço, CPU e memória por container, filas do RabbitMQ e alertas, com cores de limiar |
| **Inteligência de Negócio** | Recomendações por hora, aceitação de convites, tempo de formação de equipes, projetos por gênero, receita potencial, profissionais por especialidade, entrega de notificações por canal |
| **Evolução Dinâmica** | Cada ação da governança como marca laranja (o mouse mostra o motivo), ao lado da métrica que ela mudou |

Para achar uma requisição, use o cabeçalho `x-trace-id` da resposta. No Jaeger, cole o id em "Lookup by Trace ID". No Grafana, entre com `admin`/`admin`, abra **Explore**, escolha **Loki**, troque o editor para **Code** e busque `{projeto="cinebridge"} | correlacao="<id>"`; cada linha tem link para o trace.

### Gerando carga

Os painéis só mostram algo com tráfego. O `scripts/carga.mjs` (Node puro, igual no PowerShell e no Ubuntu) tem um cenário por regra e mostra a cada 10 s a estratégia e o cache em vigor:

```bash
npm run carga -- negocio            # os quatro gêneros, convites aceitos e recusados
npm run carga -- repetido           # sempre o mesmo pedido (regra 2 reduz a validade do cache)
npm run carga -- variado            # pedidos sempre diferentes (regra 2 aumenta validade e capacidade)
npm run carga -- cpu                # muitas consultas de profissionais (regra 3 cria réplicas)
npm run carga -- lento              # 2,5 s de lentidão simulada no recomendador (regra 1 troca de estratégia)
npm run carga -- negocio 600 8      # duração em segundos (padrão 300) e pedidos em paralelo (padrão 4)
```

### Ver a governança agindo

Com os valores padrão as janelas são longas (5 min de latência, 10 min de CPU). Para uma apresentação, o perfil de demonstração encurta só janelas e limites (1 min, 2 min, 20 MB de logs):

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

| Regra | Como provocar | O que acontece |
|---|---|---|
| 1. Estratégia | `npm run carga -- lento` | Com o p90 acima de 2 s na janela, a api passa para `orcamento`; depois do tempo de reversão, volta ao recomendador de cada tipo |
| 2. Cache | `npm run carga -- repetido` ou `variado` | Acima de 80% de acerto a validade cai pela metade; abaixo de 30%, validade e capacidade dobram |
| 3. Réplicas | `npm run carga -- cpu` | Aparece `cinebridge-profissionais-replica-1` em `docker ps`, que entra na fila e no Prometheus sozinha e sai com a CPU abaixo de 30% |
| 4. Volume | qualquer carga longa no perfil de demonstração | Nível de log sobe para `warn`, logs antigos saem do Loki e a amostragem de traces cai |

Cada ação aparece em http://localhost:3004/auditoria, nos logs da governança e no painel Evolução Dinâmica. Para rodar um ciclo na hora: `curl -X POST http://localhost:3004/ciclo`.

## Endpoints

| Serviço | Método | Rota | Descrição |
|---|---|---|---|
| api (3000) | GET | `/profissionais`, `/modelos` | Profissionais da fonte configurada; tipos de projeto e seus modelos |
| api | POST | `/recomendacoes` | Cria o projeto, devolve a equipe recomendada e registra o projeto no serviço de projetos |
| api | GET | `/recomendacoes/:id` | Situação atual da recomendação |
| api | POST | `/projetos/:id/convites` | Resposta ao convite: `{ "papel": "EDITOR", "aceito": true }`; uma recusa já escolhe outro profissional |
| api | POST | `/projetos/:id/substituicoes` | Troca o profissional de um papel: `{ "papel": "EDITOR" }` |
| api | POST | `/projetos/:id/reavaliacao` | Refaz a equipe, opcionalmente com `{ "orcamento": 150000, "prazo": "2027-06-30" }` |
| api | GET, POST | `/admin/estado`, `/admin/simulacao` | Estratégia e cache em vigor; lentidão simulada no recomendador: `{ "atrasoMs": 2500 }` (`0` desliga) |
| profissionais (3001) | GET | `/profissionais?papel=EDITOR&localizacao=São Paulo`, `/profissionais/:id` | Cadastro, com filtros opcionais |
| projetos (3002) | GET | `/projetos?status=equipe_formada&produtor=...`, `/projetos/:id` | Projetos, com situação e equipe final |
| projetos | POST | `/projetos/:id/finalizar` | Encerra a produção: `{ "metricas": { "espectadores": 1500 }, "resultados": "..." }` |
| notificações (3003) | GET | `/notificacoes?projetoId=...&destinatario=...&canal=email` | Alertas já enviados |
| governança (3004) | GET, POST | `/estado`, `/auditoria?limite=50`, `POST /ciclo` | Estado desejado e leituras; últimas ações com o motivo; um ciclo na hora |

Todos têm `GET /health` e `GET /metrics`.

Em `POST /recomendacoes`, só `tipo`, `nome` e `produtor` são obrigatórios; o resto vem de um modelo do tipo (`modelo`, padrão `padrao`) e pode ser ajustado: `orcamento`, `prazo`, `localizacao`, `genero`, `duracao`, `detalhes` do tipo, a árvore `servico`, a `estrategia` (`cosseno`, `colaborativa` ou `orcamento`) e os `decoradores` (como `["auditoria", "cache"]`). Um projeto fora das regras do seu tipo recebe `422` com a lista de `motivos`.

### Um fluxo com curl

No Linux, ou com `curl.exe` no PowerShell (outros pedidos prontos em `exemplos/`):

```bash
curl -X POST http://localhost:3000/recomendacoes -H "content-type: application/json" -d @exemplos/documentario.json
curl -X POST http://localhost:3000/projetos/<projetoId>/convites -H "content-type: application/json" -d "{\"papel\":\"EDITOR\",\"aceito\":true}"
# aceite os demais papéis; com todos aceitos, a equipe é formada
curl -X POST http://localhost:3002/projetos/<projetoId>/finalizar -H "content-type: application/json" -d "{\"resultados\":\"Estreia em festival\"}"
curl "http://localhost:3003/notificacoes?projetoId=<projetoId>"
```

### Com Postman, Insomnia ou Thunder Client

Importe `exemplos/cinebridge.postman_collection.json` (botão **Import** nas três ferramentas). Ela traz todas as requisições, inclusive o fluxo do produtor, a governança, a lentidão simulada, o trace no Jaeger e exemplos de erro. No Postman, cada recomendação guarda `projetoId`, `papel` e `traceId` para as requisições seguintes; nas outras ferramentas, preencha essas variáveis à mão.

## Configuração

Cada serviço lê o seu `servicos/<serviço>/.env` e cada banco o seu `banco.env`. Um valor inválido impede o serviço de subir, com uma mensagem dizendo os valores aceitos; depois de mudar um `.env`, rode `docker compose up -d`.

| Variável | Serviços | Uso |
|---|---|---|
| `PORT`, `DATABASE_URL`, `RABBITMQ_URL` | todos | Porta HTTP, banco do serviço, conexão AMQP |
| `NIVEL_LOG` | todos | Nível inicial dos logs; a governança pode mudar com o sistema rodando |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `AMOSTRAGEM_TRACES` | todos | Para onde vão os traces (vazio desliga) e a fração rastreada (padrão 1) |
| `RPC_TEMPO_LIMITE_MS` | api | Espera pela resposta de outro serviço antes do 503 (padrão 5000) |
| `PROFISSIONAIS` | api | `fila` (padrão), `interno` (memória) ou `linkedin` (simulado) |
| `ARMAZENAMENTO`, `PAGAMENTO`, `DECORADORES`, `NIVEL_COMPRESSAO` | api | Provedores simulados da AV3 e a pilha de decoradores |
| `ESTRATEGIA_RAPIDA` | api | Estratégia que a governança pode mandar usar (padrão `orcamento`) |
| `TAXA_PLATAFORMA` | projetos | Comissão usada na receita potencial (padrão 0,1) |
| `PROBABILIDADE_FALHA_ENTREGA` | notificações | Fração das entregas que falham de propósito (padrão 0,05) |
| `LATENCIA_MAXIMA_S`, `JANELA_CPU_S`, `LIMITE_LOGS_MB`... | governança | Limiares e janelas das regras (padrão: 2 s por 5 min, cache entre 30% e 80%, CPU 70% e 30% por 10 min) |

## Desenvolvimento

Com o Node.js 24 ou superior:

```bash
npm install          # instala o monorepo e gera os clientes do Prisma
npm test             # testes de todos os pacotes (sem Docker)
npm run typecheck
```

A api também roda sozinha, em memória: em `servicos/api`, `RABBITMQ_URL= DATABASE_URL= PROFISSIONAIS=interno npm start` (no PowerShell, `$env:RABBITMQ_URL=''; $env:DATABASE_URL=''; $env:PROFISSIONAIS='interno'; npm start`).

## Compatibilidade

- No Windows, basta o Docker Desktop (com WSL 2); todos os containers rodam no mesmo Linux em qualquer sistema.
- A governança e o Alloy usam `/var/run/docker.sock`, que o Docker Desktop expõe no mesmo caminho, então o compose é igual nos dois sistemas.
- A plataforma usa cerca de 2 GB de memória; no Docker Desktop, confira em Settings, Resources.
- Os scripts são Node puro, o fim de linha é fixado em LF e os caminhos funcionam igual nos dois sistemas.
- Testado do zero (`docker compose up -d --build` e `npm run e2e`) no Ubuntu e no Windows.

## Estrutura

```
pacotes/comum/            mensageria, RPC, eventos, /health e a observabilidade comum (logs, métricas, traces)
servicos/                 api (código das AVs 1 a 3 e ponte com as filas), profissionais, projetos,
                          notificacoes, governanca (regras em src/regras/); cada um com src/, tests/, prisma/
observabilidade/          Prometheus (e alertas), Loki, Alloy, Jaeger, Grafana e os 3 painéis
docker-compose.yml        os 15 containers, a rede e os volumes (docker-compose.demo.yml: janelas curtas)
scripts/                  e2e.mjs e carga.mjs
docs/, diagramas/         decisões de projeto e diagramas das AVs
exemplos/                 pedidos prontos e coleção do Postman
```
