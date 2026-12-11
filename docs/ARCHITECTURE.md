# Arquitectura

## Visão geral

```mermaid
flowchart LR
  Device[Tracker/GPS] -->|Protocol TCP/UDP| Traccar
  subgraph Docker Host
    Traccar[Traccar 6.17]
    PG[(PostgreSQL 17 Traccar)]
  end
  Traccar --> PG
  Traccar <-->|REST/Basic Auth| API[Node Express API]
  Traccar -->|WebSocket/SSE source| API
  API <-->|Supabase JS service role| SB[(Supabase/Postgres)]
  Browser[Next.js Browser] <-->|Supabase Auth| SB
  Browser <-->|Bearer token REST| API
  Browser <-->|SSE /api/live| API
```

## Processo backend

A entrada é `src/server.ts`. O processo cria clientes para Traccar e Supabase, inicia Express na porta configurada e abre um WebSocket com Traccar.

O backend não possui routers separadas nem uma camada de controllers/services formal. A maior parte das rotas está em `server.ts`; helpers são separados por responsabilidade:

- `auth.ts`: validação Supabase e roles.
- `permissions.ts`: filtros por veículo.
- `commands.ts`: regras de segurança do comando.
- `traccar/`: integração REST/Basic Auth e WebSocket.
- `supabase/alerts.ts`: alertas.
- `live.ts`: clientes SSE.
- `notifications.ts` e `notification-delivery.ts`: webhooks e retries.
- `report-queries.ts`: schemas Zod.

## Frontend

Aplicação Next.js App Router com as rotas `/` e `/dashboard` a montar o mesmo `Dashboard.tsx`. O componente concentra sessão, estado global da interface, chamadas REST e secções visuais, incluindo a visão geral inicial e as definições da plataforma em modo de leitura para Developer.

O frontend não usa uma biblioteca de estado global; utiliza React state e `useEffect`. O cliente Supabase é criado em `web/lib/supabase.ts`.

## Fluxo de dados

### REST normal

Frontend -> Supabase session -> bearer token -> Express -> Supabase Auth/get profile -> Traccar/Supabase -> JSON.

### Dados em tempo real

Traccar WebSocket -> Express -> filtro por utilizador -> SSE `/api/live` -> leitor fetch no frontend.

Os eventos de Traccar também são convertidos em registros `alerts` e `notifications`.

## Cache

- Relatórios de viagens e paragens são cacheados em memória por 15 segundos no processo da API.
- O limite é 100 entradas.
- Cache não é partilhado entre réplicas/processos.

## Integrações externas

- Supabase Auth e Postgres.
- Traccar REST/WebSocket.
- Google Maps JavaScript API (opcional no frontend) e Leaflet/OpenStreetMap como fallback.
- Webhooks HTTP opcionais para email/WhatsApp.

## Containers

- `compose.yaml`: Traccar + PostgreSQL privado.
- `compose.api.yaml`: API Node com ficheiro `.env.local`.
- `deploy/compose.yaml`: stack de produção preparada com API, Caddy e perfil opcional para Traccar/PostgreSQL self-hosted.
- `deploy/backup-traccar.sh`: backup diário e teste de restauro temporário para a base Traccar local.
- `Dockerfile`: multi-stage build do backend, utiliza Node 22 em runtime.

## Decisões arquitecturais

- O frontend não usa service-role key.
- Posicionamento e histórico são mantidos no Traccar, não duplicados no Supabase.
- Metadados da frota e alertas são persistidos no Supabase.
- Controlo de acesso é aplicado no backend por perfil e atribuição.
- `developer` é o único papel global; `owner` fica limitado à própria organização e às descendentes.
- Toda operação sensível usa confirmação no endpoint.
