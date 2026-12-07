# AV5: observabilidade, governança e evolução autônoma

Complementa o [README](../README.md), que explica como subir, abrir os painéis e gerar carga. Aqui ficam os fundamentos, a arquitetura da observabilidade, as métricas, as regras da governança e as decisões tomadas onde o enunciado deixava espaço ou pedia algo que hoje não se faz mais. Diagrama de implantação: [`diagramas/diagrama-av5.puml`](../diagramas/diagrama-av5.puml); microsserviços e filas: [`docs/AV4.md`](AV4.md).

## Fundamentos

| Pilar | O que é | Pergunta que responde | Aqui |
|---|---|---|---|
| Métricas | Números agregados no tempo (contadores, histogramas, medidores) | "Está bom ou ruim, e desde quando?" | prom-client, coletadas pelo Prometheus |
| Logs | Registro de cada evento, com contexto | "O que aconteceu nesta requisição?" | pino em JSON, coletados pelo Alloy e guardados no Loki |
| Traces | O caminho de uma requisição pelos serviços, em spans encadeados | "Onde o tempo foi gasto?" | OpenTelemetry, enviados ao Jaeger |

Os três só valem juntos se for possível pular de um para o outro: o id do trace vai em todo log (campo `correlacao`), então no Grafana um log do Loki tem link para o trace no Jaeger e um span tem link para os logs daquele trace.

Na engenharia de confiabilidade (SRE), um **SLI** é o indicador que o usuário sente (latência p90, taxa de erros) e um **SLO** é a meta para ele ("p90 abaixo de 2 s"). As regras da governança são SLOs com ação automática, e seguem dois cuidados da teoria de controle:

- **Janela sustentada:** só reagir quando a condição vale durante a janela inteira, não por um pico ("por mais de cinco minutos").
- **Histerese e espera entre ações:** esperar o efeito de uma ação antes da próxima, senão o sistema oscila (sobe réplica, a CPU cai, remove, a CPU sobe...).

## Arquitetura

```
 serviços (api, profissionais, projetos, notificações, governança)
   │  /metrics ─────────────────────► Prometheus ──┐
   │  stdout JSON ─► json-file ─► Alloy ─► Loki ───┼─► Grafana (3 painéis)
   │  spans OTLP/HTTP ──────────────► Jaeger ──────┘
   │
   └◄── exchange governanca.configuracao ◄── cinebridge-governanca ──► Prometheus (consulta)
                                                    └──► API do Docker (réplicas, CPU), API do Loki (exclusão)
```

| Container | Porta no host | Papel |
|---|---|---|
| `cinebridge-prometheus` | 9090 | Coleta a cada 15 s; descobre réplicas pelo DNS do Docker; alertas; retenção de 15 dias |
| `cinebridge-grafana` | 3030 | Painéis e fontes de dados provisionados por arquivo; leitura anônima |
| `cinebridge-loki` | 3100 | Logs, com retenção de 7 dias e API de exclusão ligada |
| `cinebridge-alloy` | 12345 | Lê os logs dos containers marcados com `cinebridge.logs=true` e envia ao Loki |
| `cinebridge-jaeger` | 16686, 4318 (OTLP) | Traces, guardados no Badger por 72 h |
| `cinebridge-governanca` | 3004 | O laço de controle: lê o Prometheus, aplica as regras, publica o estado desejado e escala containers |
| `cinebridge-mq` | 15692 (interna) | O plugin `rabbitmq_prometheus` expõe as métricas do broker e de cada fila |

Todos estão na rede `cinebridge-net`, cada um com o seu volume, então o histórico sobrevive a `docker compose down`.

A instrumentação é igual nos cinco serviços e fica em `pacotes/comum/src/observabilidade/`: cada `main.ts` chama `iniciarObservabilidade(servico)` e recebe logger, métricas, rastreamento e a assinatura do estado desejado. Os arquivos são `logs.ts` (pino, com o `console` antigo redirecionado), `metricas.ts` (prom-client, métricas HTTP, span de servidor e `/metrics`), `rastreamento.ts` (provedor OpenTelemetry, propagação W3C, amostragem ajustável), `TransporteRastreado.ts` e `index.ts` (que aplica nível de log e amostragem vindos da governança). O `TransporteRastreado` é um Decorator do `Transporte` da AV4: põe o contexto do trace nos cabeçalhos AMQP sem que o código das filas saiba que existe rastreamento.

## Instrumentação

### Logs

Cada linha é um objeto JSON na saída padrão:

```json
{"nivel":"info","timestamp":"2026-12-06T01:42:14.706Z","servico":"cinebridge-api","instancia":"d8a669c94275",
 "correlacao":"c523ecb27520713e5d31c59000287aa9","span":"5d31c59000287aa9","reqId":"req-1a",
 "mensagem":"request completed","responseTime":48.2}
```

Os campos pedidos são `timestamp` (ISO 8601), `nivel`, `servico` (com `instancia`, o hostname, para separar réplicas), `correlacao`, `mensagem` e os metadados (`reqId`, `projetoId`, `fila`, `tipo`...). A correlação é o id do trace ativo, posto por um `mixin` do pino: o mesmo valor busca no Loki e abre no Jaeger. No Loki, `nivel` vira rótulo e `correlacao` vai como metadado estruturado (como rótulo, multiplicaria os fluxos).

### Métricas

Toda série leva o rótulo `servico`. Além das métricas padrão do prom-client (CPU e memória do processo, heap, event loop, coleta de lixo):

| Métrica | Tipo | Serviço | O que mede |
|---|---|---|---|
| `http_requisicoes_total`, `http_requisicao_duracao_segundos`, `http_payload_bytes` | contador, histogramas | todos | Taxa, erros, latência por rota (p50, p90, p99) e tamanho dos corpos |
| `cinebridge_profissionais_total`, `..._por_especialidade` | medidor | profissionais | Cadastro e distribuição por especialidade |
| `cinebridge_projetos{genero,status}`, `cinebridge_projetos_ativos` | medidor | projetos | Projetos por gênero (tipo) e situação |
| `cinebridge_receita_potencial_reais{genero,situacao}` | medidor | projetos | Comissão da plataforma (veja as decisões) |
| `cinebridge_formacao_equipe_segundos{genero}` | histograma | projetos | Da criação do projeto até a equipe formada |
| `cinebridge_recomendacao_duracao_segundos`, `..._compatibilidade` | histograma | api | Tempo de cada algoritmo e compatibilidade média da equipe (a "precisão") |
| `cinebridge_recomendacoes_total`, `cinebridge_convites_total`, `cinebridge_equipes_formadas_total`, `cinebridge_substituicoes_total` | contador | api | Fluxo do produtor |
| `cinebridge_cache_leituras_total{resultado}`, `cinebridge_cache_validade_segundos`, `..._capacidade`, `..._entradas` | contador, medidor | api | Taxa de acerto e configuração atual do cache |
| `cinebridge_estrategia_ativa{estrategia}` | medidor | api | 1 na estratégia em vigor |
| `cinebridge_notificacoes_total{canal,resultado}` | contador | notificações | Entregas e falhas por canal |
| `cinebridge_config_versao`, `..._nivel_log`, `..._amostragem_traces` | medidor | todos | Qual estado desejado cada instância aplicou |
| `cinebridge_container_cpu_percentual`, `cinebridge_container_memoria_bytes`, `..._limite_bytes` | medidor | governança | CPU (em relação ao limite) e memória de cada container |
| `cinebridge_volume_bytes{volume}` | medidor | governança | Tamanho dos dados do Loki e do Jaeger |
| `cinebridge_governanca_acoes_total`, `..._estado`, `..._replicas_extras` | contador, medidor | governança | Ações executadas, estado desejado e réplicas criadas |

As métricas do RabbitMQ (mensagens prontas e não confirmadas, consumidores, publicações e entregas por fila) vêm do plugin `rabbitmq_prometheus`. As contagens de projetos são feitas pelo banco a cada coleta, numa consulta agregada (`GROUP BY tipo, status`): ler a tabela inteira deixava o `/metrics` em 2,5 s com alguns milhares de projetos.

### Traces

```
POST /recomendacoes (api, SERVER)
 ├─ recomendar documentario (api)
 │   ├─ consulta-profissionais publicar (api, PRODUCER)
 │   │   └─ consulta-profissionais processar (profissionais, CONSUMER)
 │   │       └─ resposta-rpc publicar (profissionais, PRODUCER) ...
 ├─ consulta-projetos publicar (api, PRODUCER)
 │   └─ consulta-projetos processar (projetos, CONSUMER)
 │       └─ eventos-projetos publicar (projetos) ─► eventos-projetos processar (notificações)
 └─ eventos-recomendacao publicar (api) ─► eventos-recomendacao processar (notificações)
```

- **HTTP:** cada requisição abre um span de servidor, que continua o trace de quem chamou se vier `traceparent`, e devolve o id em `x-trace-id`.
- **RabbitMQ:** o `TransporteRastreado` injeta o `traceparent` (W3C Trace Context) em cada mensagem e o consumidor abre o span filho a partir dele.
- **Envio e amostragem:** OTLP por HTTP ao Jaeger, em lotes. A amostragem começa em 100% e a governança pode reduzi-la; uma requisição que chega com `traceparent` amostrado é sempre registrada (o e2e usa isso).

Um detalhe do Fastify: a leitura do corpo perde o contexto assíncrono do Node, então o contexto do span é restaurado no gancho `preValidation`. Sem isso, os spans das filas ficavam órfãos em todo POST.

## Painéis

Ficam em `observabilidade/grafana/dashboards/`, carregados na subida do Grafana, com descrição em cada painel (ícone "i") e links entre si.

**Saúde Operacional:** latência p50, p90 e p99 (limiares em 1 s e 2 s), erros e requisições por serviço, CPU e memória de cada container, filas (prontas, não confirmadas, consumidores, descartadas), event loop e heap. Os alertas visuais são as cores de limiar e as regras do Prometheus (`observabilidade/prometheus/alertas.yml`), listadas no topo quando disparam:

| Alerta | Condição | Severidade |
|---|---|---|
| `ServicoFora` | uma instância sem responder por 1 min | crítica |
| `LatenciaAlta` | p90 de um serviço acima de 2 s por 5 min | crítica |
| `TaxaDeErrosAlta` | mais de 5% de respostas 5xx por 5 min | crítica |
| `CpuAlta` | CPU de um container acima de 90% do limite por 5 min | alerta |
| `FilaAcumulando` | mais de 100 mensagens prontas numa fila por 2 min | alerta |
| `MensagensDescartadas` | alguma mensagem numa fila de descartadas | alerta |

**Inteligência de Negócio:** recomendações por hora e gênero, aceitação de convites, tempo de formação de equipes, projetos por gênero e situação, receita potencial, profissionais por especialidade, entrega de notificações por canal, tempo de cada algoritmo, equipes formadas e substituições.

**Evolução Dinâmica:** cada ação da governança vira uma anotação (marca laranja vertical) lida da auditoria no Loki, com a ação e o motivo no mouse. Cada painel põe a configuração ao lado da métrica que ela afeta: estratégia e latência p90 (e a compatibilidade perdida com a troca), cache e taxa de acerto, réplicas e CPU, volume e amostragem, nível de log, propagação da versão do estado entre as instâncias e as linhas de auditoria.

## Governança

`servicos/governanca` é um microsserviço como os outros (Fastify, pino, `/metrics`, `/health`), com um laço a cada 15 s:

1. mede CPU e memória de cada container (API do Docker) e o tamanho dos volumes do Loki e do Jaeger;
2. consulta o Prometheus (latência, cache, CPU, crescimento dos volumes, cada um na sua janela);
3. passa as leituras pelas quatro regras, funções puras em `src/regras/`, testadas sem Docker nem Prometheus;
4. executa as ações, registra cada uma na auditoria e, se o estado desejado mudou, aumenta a versão e grava em `/dados/estado.json`;
5. publica o estado desejado completo no exchange `governanca.configuracao`.

### Estado desejado em vez de comandos

A governança não manda "troque a estratégia"; publica o estado inteiro que quer ver:

```json
{ "versao": 15, "emitidoEm": "...", "estrategia": "orcamento",
  "cache": { "validadeMs": 30000, "capacidade": 500 }, "nivelLog": "warn", "amostragemTraces": 0.5 }
```

O exchange é **fanout** e cada instância tem a sua fila exclusiva, então todas as réplicas recebem (numa fila única, disputariam a mensagem). O estado é republicado **a cada ciclo** e cada serviço ignora versões já aplicadas: réplicas novas, serviços reiniciados e mensagens perdidas se acertam no ciclo seguinte. É o modelo de reconciliação do Kubernetes: declarar o estado desejado e convergir para ele.

### As regras

| Regra | Condição (padrões do enunciado) | Ação | Volta |
|---|---|---|---|
| 1. Estratégia | p90 do recomendador principal acima de 2 s durante 5 min inteiros | api passa a usar `orcamento` (regras de orçamento) | depois de 15 min, devolve cada tipo ao seu recomendador; se a lentidão continuar, troca de novo |
| 2. Cache | acerto abaixo de 30% (com pelo menos 20 leituras) | dobra validade e capacidade, até 2 h e 5000 entradas | |
| | acerto acima de 80% | reduz a validade pela metade, até 30 s | espera 5 min entre ajustes |
| 3. Escalonamento | CPU média de um serviço acima de 70% durante 10 min inteiros | cria uma réplica (no máximo 2 extras) | |
| | abaixo de 30% durante 10 min inteiros | remove as réplicas extras | espera uma janela depois de cada mudança |
| 4. Volume | logs acima de 512 MB, ou crescimento que estoura o limite em 24 h | nível `warn` e exclusão no Loki dos logs com mais de 24 h | volta a `info` com menos da metade do limite, depois de 15 min |
| | traces acima de 512 MB, ou crescimento que estoura o limite em 24 h | amostragem pela metade (mínimo 10%) | dobra de volta com folga |

Os valores estão em `servicos/governanca/.env`; o `docker-compose.demo.yml` encurta só janelas e limites (1 min de latência, 2 min de CPU, 20 MB de volume) para ver as quatro regras numa apresentação, com o mesmo código.

**Janelas sustentadas no PromQL.** "Por mais de cinco minutos" é calculado pelo Prometheus, sem estado em memória: `min_over_time(...[5m:15s])` acima do limite significa que a janela inteira esteve acima, e `count_over_time` exige pelo menos 80% da janela com dados. Pouco tráfego ou um serviço recém-subido não disparam nada.

**Regra 1.** O "recomendador principal" é o que a fábrica de cada tipo (AV2) cria (`RecomendadorDocumentario`, `RecomendadorAnimacao`, `RecomendadorPublicitario`; a ficção usa cosseno). A latência medida exclui a estratégia rápida, senão a troca se desfaria sozinha. A troca não afeta quem pediu uma estratégia no corpo da requisição.

**Regra 3.** A réplica é criada pela API do Docker copiando imagem, variáveis, comando, healthcheck, limites e rótulos do original, com nome `<serviço>-replica-N` e **apelido de rede igual ao nome do serviço**. Os rótulos do Compose fazem o `down` removê-la. Como os serviços escaláveis são consumidores de fila, ela divide o trabalho assim que se conecta ao RabbitMQ, sem balanceador, e o Prometheus a descobre pelo mesmo apelido (`dns_sd_configs`).

**Regra 4.** A rotação e a compactação têm duas camadas. A estática está sempre ligada: o Docker roda os arquivos de log (3 de 10 MB), o Loki apaga o que passa de 7 dias e o Badger descarta spans com mais de 72 h e se compacta sozinho. A dinâmica é da governança: apaga logs antigos pela API do Loki, sobe o nível de log e reduz a amostragem.

### Auditoria

Cada ação vai para `/dados/auditoria.jsonl` (volume `governanca-dados`), para um log `warn` com `tipo: "auditoria"` (que o painel lê do Loki) e para o contador `cinebridge_governanca_acoes_total`, dizendo o que mudou, de quanto para quanto e por quê:

```json
{"acao":"trocar_estrategia","resultado":"ok","de":null,"para":"orcamento",
 "mensagem":"latência p90 do recomendador principal acima de 2 s durante 300 s (mínimo na janela: 2.41 s)"}
```

## Decisões em relação ao enunciado

| Enunciado | O que foi feito | Por quê |
|---|---|---|
| Loki recebendo logs "pelo driver de logging do Docker" | Driver `json-file` com rotação, lido pelo **Grafana Alloy** pela API do Docker | O driver do Loki é um plugin instalado à mão em cada máquina, não existe para o Docker Desktop no Windows em todas as versões e pode travar a parada dos containers se o Loki cair. O Alloy é o coletor oficial (sucessor do Promtail, descontinuado) e só lê o que o `json-file` grava |
| `jaegertracing/all-in-one` | `jaegertracing/jaeger:2.20.0` (Jaeger v2) | O v1 saiu de suporte em dezembro de 2025. Fixado na 2.20 porque a 2.21 removeu a API HTTP que a fonte Jaeger do Grafana usa (2.21 a 2.23 dão 404) |
| Exporter do RabbitMQ | Plugin `rabbitmq_prometheus`, nativo desde o 3.8 | Caminho recomendado pela documentação do RabbitMQ, sem container a mais; `/metrics/detailed` dá as métricas por fila |
| "Uso de CPU e memória de cada container" | A governança lê `/containers/{id}/stats` e expõe como métrica | O cAdvisor monta pastas do hospedeiro que não existem no Docker Desktop do Windows; a API do Docker é igual nos dois sistemas e a governança já precisava dela |
| CPU acima de 70% | 70% **do limite de CPU do container** (`cpus: 0.5` nos consumidores) | Sem limite, "70%" dependeria dos núcleos da máquina; com limite, a regra vale igual em qualquer uma |
| Escalar "um serviço" | Só os três consumidores de fila | Uma réplica da api não receberia requisições sem balanceador; os consumidores dividem a fila sozinhos |
| "Publicar mensagens em filas específicas" | Fanout `governanca.configuracao`, uma fila exclusiva por instância | Numa fila só, as réplicas disputariam a mensagem e só uma aplicaria |
| Mensagem pedindo a troca | Estado desejado completo e versionado, republicado a cada ciclo | Idempotente, sobrevive a mensagens perdidas e reinícios |
| Troca de estratégia | Vale para quem não escolheu uma | A estratégia no corpo da requisição é decisão de negócio do produtor (desde a AV1) |
| Recomendador acima de 2 s | Lentidão **simulada** por `POST /admin/simulacao` (`npm run carga -- lento`) | Os algoritmos rodam em milissegundos; a simulação atrasa só o principal, então a troca tem efeito visível |
| Taxa de entrega por canal | 5% de falhas simuladas (`PROBABILIDADE_FALHA_ENTREGA`) | E-mail e mensagem interna são simulados desde a AV2 e nunca falhavam |
| Receita potencial | Comissão de 10% (`TAXA_PLATAFORMA`) sobre o custo estimado dos projetos em negociação e sobre o preço da equipe nos com equipe formada | O enunciado não define; a plataforma ganha intermediando a contratação |
| `opentelemetry-api` | `@opentelemetry/api` com o SDK de traces montado à mão | A instrumentação automática traz dezenas de pacotes e, com ESM (desde a AV1), depende de ganchos de carregamento do Node; a manual cabe num arquivo e segue o RPC da AV4 |
| Logs em JSON | O `console` das AVs anteriores também passa pelo pino | Os observadores da AV1 saem em JSON com correlação |
| Governança | Roda como root no container | Para usar o socket do Docker; em produção, um proxy do socket com permissões restritas |
| Imagens | Versões fixas (Prometheus v3.16.0, Grafana 13.2.7, Loki 3.7.11, Alloy v1.22.0) | `latest` mudaria o comportamento entre a entrega e a correção |
| Grafana na porta 3000 | 3030 no host | A 3000 é da api desde a AV1 |
| Node.js | `node:24-alpine`, como na AV4 | Prisma 7, Fastify 5 e Vitest 5 não rodam no 18 |

## Limitações conhecidas

- **A api não escala:** exigiria um balanceador (nginx ou Traefik) na frente, mudando a porta de entrada das AVs anteriores.
- **Remoção de réplica:** o Prometheus pode tentar coletá-la uma vez antes de atualizar o DNS (até 15 s), e o painel mostra uma instância fora por um instante; o `ServicoFora` espera 1 min e não dispara.
- **Socket do Docker:** quem o tem controla o Docker da máquina. Aceitável em desenvolvimento; em produção, a governança falaria com um orquestrador (Kubernetes, com o seu escalonador horizontal).
- **Tamanho dos volumes:** mede os blocos ocupados (o Badger reserva arquivos esparsos de 2 GB), e o crescimento só é calculado com 15 min de histórico.
- **Uma governança só:** se cair, a plataforma segue com o último estado aplicado até ela voltar (`restart: unless-stopped`, estado em volume).
- **Windows:** a subida do zero e o `npm run e2e` passaram no Ubuntu e no Windows; a demonstração das quatro regras foi feita no Ubuntu.

## Testes

| Pacote | Testes | O que a AV5 acrescentou |
|---|---|---|
| `pacotes/comum` | 25 | Trace atravessando RPC e eventos, fanout a todas as instâncias, campos do log, `/metrics`, estado desejado, limites da amostragem |
| `servicos/api` | 162 | Cache reconfigurável e medido, tempo por algoritmo, lentidão simulada, contadores de negócio, troca de estratégia e prioridade do produtor |
| `servicos/profissionais` | 6, mais 2 com banco | |
| `servicos/projetos` | 8 | Projetos ativos, receita potencial, tempo de formação de equipe |
| `servicos/notificacoes` | 8 | Falha de entrega simulada e contagem por canal |
| `servicos/governanca` | 28 | Cada regra com os limiares (janela incompleta, pico isolado, limites, espera, histerese); o ciclo com Prometheus e Docker falsos; volumes com arquivos esparsos |

Com a plataforma no ar, o `npm run e2e` confere, além do fluxo da AV4, as métricas de domínio em cada `/metrics`, os alvos do Prometheus, o trace de uma recomendação no Jaeger pelos quatro serviços, os logs no Loki com o mesmo id de correlação e o estado da governança.
