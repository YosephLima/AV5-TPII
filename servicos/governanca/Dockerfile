# cinebridge-governanca. Construído a partir da raiz do repositório (npm workspaces):
#   docker build -f servicos/governanca/Dockerfile .
FROM node:24-alpine

# curl para o healthcheck do docker compose.
RUN apk add --no-cache curl

WORKDIR /usr/src/app

# Primeiro só os manifestos: enquanto as dependências não mudam, o Docker reaproveita a camada do npm ci.
COPY package.json package-lock.json ./
COPY pacotes/comum/package.json pacotes/comum/
COPY servicos/api/package.json servicos/api/
COPY servicos/profissionais/package.json servicos/profissionais/
COPY servicos/projetos/package.json servicos/projetos/
COPY servicos/notificacoes/package.json servicos/notificacoes/
COPY servicos/governanca/package.json servicos/governanca/
RUN npm ci --omit=dev --workspace=@cinebridge/governanca --ignore-scripts && npm cache clean --force

COPY tsconfig.base.json ./
COPY pacotes/comum pacotes/comum
COPY servicos/governanca servicos/governanca
WORKDIR /usr/src/app/servicos/governanca

ENV PORT=3004
EXPOSE 3004
# Sem USER node: a governança fala com o Docker pelo socket montado, que só o root do container pode abrir
# sem depender do grupo do Docker na máquina (o id do grupo muda de um Linux para outro, e no Windows nem existe).
CMD ["npm", "run", "--silent", "container"]
