# Fleet Tracking

Plataforma web de gestão e monitorização de uma frota através do Traccar. O sistema combina autenticação e controlo de acesso da Supabase, dados operacionais do Traccar e uma interface Next.js.

## Problema e objetivo

O projecto pretende permitir que operadores acompanhem veículos em tempo real, consultem histórico e viagens, recebam alertas, definam geocercas e, para funções administrativas, gerem veículos e utilizadores. O estado de produção não foi validado: a configuração do servidor, protocolo do rastreador e credenciais são pendentes.

## Funcionalidades principais

- Login por email/senha através da Supabase.
- Lista de veículos e posições, com filtros por estado.
- Mapa OpenStreetMap em tempo real.
- Viagens, paragens e relatório de rota.
- Alertas reconhecidos/resolvidos.
- Notificações internas e entrega por webhooks de email/WhatsApp.
- Criação, edição e remoção administrativa de veículos.
- Criação e edição de utilizadores e atribuição de veículos.
- Geocercas circulares e poligonais.
- Auditoria administrativa.
- Bloqueio seguro de motor com confirmação e validação da posição.

## Tecnologias

| Componente | Tecnologia |
| --- | --- |
| Backend | Node.js 20+, Express 5, TypeScript 5, Zod |
| Frontend | Next.js 16, React 19, TypeScript |
| Base de dados operacional | PostgreSQL 17 executado via Docker/Traccar |
| Dados de aplicação | Supabase/Postgres, Auth e RLS |
| Rastreamento | Traccar 6.17 via REST e WebSocket |
| Mapa | Leaflet/React-Leaflet e OpenStreetMap |
| Segurança HTTP | Helmet, CORS, bearer tokens |
| Testes | Node test runner através de `tsx` |
| Containers | Docker e Docker Compose |

## Pré-requisitos

- Node.js >=20 e npm.
- Docker Engine e Docker Compose, para Traccar/PostgreSQL.
- Projecto Supabase com Auth e SQL migrations aplicadas.
- Instância Traccar acessível por API.

## Instalação

```powers
Set-Location "C:\Users\Michel\Desktop\dev things\tracker-system"
npm install
Set-Location web
npm install
Set-Location ..
```

## Configuração

### Backend

Copiar `.env.example` para `.env.local` e preencher valores no ambiente local. Nunca adicionar o service-role key ao frontend.

Variáveis obrigatórias:

- `TRACCAR_API_URL`
- `TRACCAR_EMAIL`
- `TRACCAR_PASSWORD`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Variáveis opcionais:

- `PORT`
- `CORS_ORIGINS`
- `NOTIFICATION_EMAIL_WEBHOOK_URL`
- `NOTIFICATION_WHATSAPP_WEBHOOK_URL`

### Frontend

Copiar `web/.env.example` para `web/.env.local`. Configurar apenas URL/anon key da Supabase e URL pública da API.

### Base de dados

Numa base nova, aplicar `supabase/migrations/001_*.sql` a `016_*.sql` pela ordem numérica. Numa base existente, não reaplicar migrations: confirmar primeiro o schema e o ledger. No projecto actual, os efeitos de segurança de 014 estão presentes no catálogo, mas o ledger não mostra 014; as colunas de 015/016 existem, mas o ledger também não mostra essas versões. Reconciliar o histórico antes de qualquer migration ou deployment.

Antes de activar o novo isolamento organizacional, mapear os dados legados: uma consulta de leitura encontrou um Owner activo sem organização e duas atribuições `user_devices` sem organização. Não atribuir organizações automaticamente sem confirmar a relação correcta.

### Traccar

```powers
docker compose up -d
docker compose ps
docker compose logs --tail=100 traccar database
```

O Compose expõe Traccar apenas em `127.0.0.1:8082`. A porta 5023 também é publicada apenas localmente neste ficheiro e deve ser confirmada como válida para o dispositivo real.

## Execução

```powers
# Backend, na raiz
npm run dev

# Frontend
Set-Location web
npm run dev
```

Padrão: API em `http://localhost:3000` e Next.js em `http://localhost:3001` ou porta indicada pelo Next.

## Testes e builds

```powers
npm test
npm run build
Set-Location web
npm run build
```

No estado actual existem testes unitários para permissões, segurança de bloqueio, viagens, queries, geofences, alertas e notificações. Não existem testes integrados confirmados com Traccar/Supabase reais.

O workflow do GitHub Actions em `.github/workflows/ci.yml` executa testes e builds da API/frontend em Node.js 20 e 22, e constrói a imagem Docker da API. Não precisa de credenciais Supabase ou Traccar.

## Preparação para deployment

Para produção, o alvo seleccionado é frontend na Vercel e API num VPS com Docker Compose/Caddy. O pacote preparado está em `deploy/`: usa `app.<domínio>` e `api.<domínio>` como subdomínios separados, mantém a API sem porta pública e termina TLS no Caddy. A imagem verifica `/health` para reportar o estado do processo, não a conectividade com Traccar ou Supabase.

O pacote inclui templates de ambiente, backup diário/restauro de teste para PostgreSQL do Traccar self-hosted e checklist. A base Supabase continua gerida pela Supabase e requer backup/restauro de teste configurado no plano/projecto. Nenhum domínio, segredo ou deployment real foi configurado ou publicado.

## Documentação técnica

- [AGENTS.md](AGENTS.md) — instruções permanentes para agentes de programação.
- [Visão geral](docs/PROJECT_OVERVIEW.md)
- [Arquitectura](docs/ARCHITECTURE.md)
- [Base de dados](docs/DATABASE.md)
- [Backend](docs/BACKEND.md)
- [Frontend](docs/FRONTEND.md)
- [Referência da API](docs/API_REFERENCE.md)
- [Autenticação](docs/AUTHENTICATION.md)
- [Regras de negócio](docs/BUSINESS_LOGIC.md)
- [Inventário de funcionalidades](docs/FEATURES.md)
- [Ambiente](docs/ENVIRONMENT_SETUP.md)
- [Problemas conhecidos](docs/KNOWN_ISSUES.md)
- [Roadmap](docs/ROADMAP.md)
- [Estrutura de ficheiros](docs/FILE_STRUCTURE.md)
- [Checklist de deployment](deploy/DEPLOYMENT_CHECKLIST.md)
