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
- `/api` limita pedidos a 120 por minuto e por IP, excluindo preflight `OPTIONS`. Só confia num salto de proxy quando `TRUST_PROXY=1`, usado no stack de produção atrás do Caddy.
- `requireUser` valida Supabase access token.
- `requireRole` aplica lista explícita de roles.

O Programador é o único papel global. O Dono só acede à própria organização e às descendentes; os outros papéis mantêm filtros de veículos atribuídos.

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

`GET /api/reports/trips` e `GET /api/reports/stops` usam cache em memória por 15 segundos. Chave inclui caminho e parâmetros Zod.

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
