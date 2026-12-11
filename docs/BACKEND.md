# Backend

## Stack

- Node.js >=20
- Express 5
- TypeScript ES2022
- Zod
- Supabase JS
- Traccar REST/WebSocket
- Helmet e CORS

## Entry point

`src/server.ts` cria a aplicação Express, configura middleware, liga as rotas, inicia o servidor HTTP e abre o WebSocket do Traccar.

O módulo `src/config.ts` usa `dotenv/config` e falha no arranque quando falta qualquer variável obrigatória.

## Estrutura

| Ficheiro | Responsabilidade |
| --- | --- |
| `src/server.ts` | Rotas, cache, workers, auditoria e arranque |
| `src/auth.ts` | Validação bearer, perfil e roles |
| `src/permissions.ts` | Acesso por dispositivo |
| `src/organization-quota-errors.ts` | Tradução de rejeições de quota transaccionais |
| `src/cors.ts` | Validação de origens CORS |
| `src/rate-limit.ts` | Limitação de pedidos da API |
| `src/geofences.ts` | Filtragem de geocercas por dispositivo autorizado |
| `src/commands.ts` | Segurança de engine stop/resume |
| `src/report-queries.ts` | Validação Zod de queries |
| `src/traccar/client.ts` | REST Basic Auth |
| `src/traccar/socket.ts` | Sessão/WebSocket Traccar |
| `src/supabase/alerts.ts` | CRUD de alertas |
| `src/live.ts` | Broadcast SSE |
| `src/notifications.ts` | Webhooks |
| `src/notification-delivery.ts` | Política de retries |
| `src/alert-status.ts` | Transições de estado |

## Middleware

- `helmet()` com headers de segurança.
- JSON limitado a 1 MB.
- CORS permite origem local, ausência de `Origin` e origens exactas definidas em `CORS_ORIGINS`; previews Vercel têm de ser configurados explicitamente.
- A API limita cada rota por identidade: 120 pedidos/minuto por utilizador autenticado em rotas normais, 20 em leituras dispendiosas e 10 em todos os pedidos de escrita (`POST`, `PUT`, `PATCH`, `DELETE`). `/api/reports/trips` tem um limite separado de 1200/minuto porque a interface faz uma chamada por veículo (até 500 por carga, e pode carregar visão geral e viagens no mesmo minuto). Pedidos sem bearer válido são limitados a 10/minuto por IP e rota; `OPTIONS` é excluído. Login é feito pelo Supabase Auth no frontend, não por uma rota da API.
- Os limites podem ser ajustados com `RATE_LIMIT_UNAUTHENTICATED_PER_MINUTE` (10), `RATE_LIMIT_STANDARD_PER_MINUTE` (120), `RATE_LIMIT_EXPENSIVE_READ_PER_MINUTE` (20), `RATE_LIMIT_TRIPS_PER_MINUTE` (1200) e `RATE_LIMIT_WRITE_PER_MINUTE` (10). Os valores devem ser inteiros positivos; configuração inválida impede o arranque.
- `TRUST_PROXY=1` faz o Express confiar num salto. O Compose de produção coloca a API atrás de um único Caddy, sem porta pública directa, e define esta variável; sem ela, `req.ip` será o endereço do proxy. Não activar a confiança se houver acesso directo público à API.
- `requireUser` valida Supabase access token.
- `requireRole` aplica lista explícita de roles.

O Programador é o único papel global. O Dono só acede à própria organização e às descendentes; os outros papéis mantêm filtros de veículos atribuídos.

O backend usa RPCs para quotas atómicas de Owner definidas em `docs/drafts/020_atomic_organization_quotas.sql`. O utilizador reportou que executou o SQL no Supabase em 2026-12-11, mas não sabe se já tinha sido aplicado; a presença e as permissões das funções não foram verificadas independentemente. Confirmar o estado remoto por leitura antes de voltar a executar o SQL.

## Autenticação

O backend recebe `Authorization: Bearer <Supabase access token>`. A validação chama `supabase.auth.getUser(token)`. Depois consulta `app_profiles` e `user_devices` com service role.

Um utilizador é rejeitado quando não tem perfil válido, está desabilitado ou não pode ser carregado devido a erro.

## Validação

Zod é usado em:

- Criação/edição/remoção de veículos.
- Geocercas.
- Comandos.
- Alertas.
- Utilizadores.
- Queries de posição e relatórios.

Parâmetros de erro são devolvidos como JSON, com variação de formato segundo a rota.

## Integração Traccar

`TraccarClient` utiliza Basic Auth para cada REST request. `createSession` cria uma sessão por cookie para o WebSocket. O socket reconecta após 5 segundos quando fechado.

O REST mantém fallback independente: a API continua a responder se o WebSocket falhar.

## Alertas

Eventos recebidos pelo WebSocket são enviados para `alerts` e `notifications`, com `upsert` por `event_id`. A criação é deduplicada em memória e no banco.

## Notificações

Há duas partes:

- Notificação interna Supabase.
- Entrega externa por email/WhatsApp com webhook.

Cada canal cria uma linha em `notification_deliveries`. Um worker recupera leases expiradas e tenta cada batch até 25 jobs. Retentativas: 1 min, 5 min, 15 min e 60 min; a quinta tentativa falha definitivamente.

## Cache

`GET /api/reports/trips`, `/api/reports/trips/batch` e `GET /api/reports/stops` usam cache em memória por 15 segundos. Chave inclui caminho e parâmetros validados.

A rota de viagens em lote valida o âmbito de todos os dispositivos e consulta o Traccar `/api/reports/trips` individualmente, até quatro veículos em simultâneo. Falhas isoladas são devolvidas em `failedDeviceIds`; respostas vazias do Traccar são preservadas como listas vazias.

## Auditoria

As operações administrativas e alterações de alertas tentam inserir em `action_audit`. Falha de auditoria é registada no console mas não faz rollback da operação principal.

## Iniciar

```powers
npm run dev
npm run build
npm start
```

Docker:

```powers
docker compose -f compose.api.yaml up -d --build
```
