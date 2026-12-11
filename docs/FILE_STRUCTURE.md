# Estrutura de ficheiros

## Raiz

| Caminho | Responsabilidade |
| --- | --- |
| `package.json` | Dependências/scripts do backend |
| `tsconfig.json` | Compilação TypeScript backend |
| `Dockerfile` | Build/runtime da API |
| `compose.yaml` | Traccar e PostgreSQL |
| `compose.api.yaml` | Container da API |
| `.env.example` | Modelo de variáveis backend |
| `.gitignore` | Exclusão de secrets/build/dependências |
| `.dockerignore` | Exclui secrets, frontend e ficheiros fora do build da API |
| `README.md` | Entrada rápida |
| `AGENTS.md` | Instruções permanentes |

## Deployment

| Caminho | Responsabilidade |
| --- | --- |
| `deploy/compose.yaml` | API/Caddy e perfil opcional Traccar/PostgreSQL self-hosted |
| `deploy/Caddyfile` | Reverse proxy HTTPS para a API |
| `deploy/.env.example` | Variáveis de Compose sem segredos reais |
| `deploy/api.env.example` | Template de ambiente server-only da API |
| `deploy/backup-traccar.sh` | Dump diário, teste de restauro e retenção |
| `deploy/DEPLOYMENT_CHECKLIST.md` | Checklist de DNS, firewall, Supabase e publicação |

## Backend

| Caminho | Responsabilidade |
| --- | --- |
| `src/server.ts` | Entry point, rotas e workers |
| `src/config.ts` | Variáveis obrigatórias/opcionais |
| `src/auth.ts` | Sessão Supabase, perfis e roles |
| `src/permissions.ts` | Permissão por dispositivo |
| `src/commands.ts` | Safety engine stop |
| `src/report-queries.ts` | Schemas Zod |
| `src/live.ts` | Clientes SSE |
| `src/supabase/alerts.ts` | Operações alertas |
| `src/traccar/client.ts` | REST Traccar |
| `src/traccar/socket.ts` | WebSocket Traccar |
| `src/notifications.ts` | Webhook delivery |
| `src/notification-delivery.ts` | Retry policy |
| `src/alert-status.ts` | Transições alertas |
| `src/types.ts` | Tipos live |

## Frontend

| Caminho | Responsabilidade |
| --- | --- |
| `web/app/layout.tsx` | Layout raiz |
| `web/app/page.tsx` | Página que monta dashboard |
| `web/app/globals.css` | Estilos globais |
| `web/components/Dashboard.tsx` | UI, sessão, estado e API |
| `web/components/TrackerMap.tsx` | Mapa Leaflet |
| `web/lib/supabase.ts` | Cliente browser |
| `web/lib/position-state.ts` | Merge/status posições |
| `web/lib/engine-stop.ts` | Feedback safety |
| `web/lib/geofences.ts` | Parse/WKT geofence |
| `web/lib/trips.ts` | Normalização viagem |
| `web/lib/units.ts` | Conversão de unidades |

## Supabase

| Caminho | Responsabilidade |
| --- | --- |
| `supabase/migrations/001_tracker_positions.sql` | Tabela alerts inicial |
| `002_alert_access.sql` | Perfis, atribuições e RLS |
| `003_fleet_vehicles.sql` | Metadados veículos |
| `004_action_audit.sql` | Auditoria |
| `005_notifications.sql` | Notificações |
| `006_service_role_table_grants.sql` | Grants service role |
| `007_notification_deliveries.sql` | Fila delivery |

## Testes

`test/**/*.test.ts` contém testes Node test para:

- alertas;
- engine stop backend/UI;
- geofences;
- notificações;
- permissões;
- posições;
- queries;
- viagens.
