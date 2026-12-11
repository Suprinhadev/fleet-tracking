# Base de dados

## Sistemas utilizados

- PostgreSQL de aplicação via Supabase: perfis, veículos, atribuições, alertas, notificações e auditoria.
- PostgreSQL interno do Traccar: definido em `compose.yaml` como `traccar`. Não existem migrations deste projecto para o schema interno do Traccar.

## Migrations Supabase

Aplicar por ordem:

1. `001_tracker_positions.sql`
2. `002_alert_access.sql`
3. `003_fleet_vehicles.sql`
4. `004_action_audit.sql`
5. `005_notifications.sql`
6. `006_service_role_table_grants.sql`
7. `007_notification_deliveries.sql`
8. `008_phase1_security_foundations.sql`
9. `009_phase2_organizations_groups.sql`
10. `010_phase3_permissions_plans.sql`
11. `011_session_revocation.sql`
12. `012_hierarchical_plans.sql`
13. `013_vehicle_soft_delete.sql`
14. `014_restrict_browser_table_access.sql`
15. `015_account_lifecycle.sql`
16. `016_organization_archiving.sql`
17. `017_vehicle_group_unique_members.sql` (aplicação remota confirmada pelo utilizador em 2026-12-05)
18. `018_owner_permission_preset.sql` (aplicação remota confirmada pelo utilizador em 2026-12-05; acrescenta `users.manage` ao preset `completo`)
19. `019_vehicle_speed_limits.sql` (limites opcionais de 1–300 km/h em veículos e grupos; aplicação remota confirmada pelo utilizador em 2026-12-05)

O utilizador confirmou que as migrations 008–019 estão aplicadas no remoto e que não há migrations pendentes. Não as reaplicar. Uma consulta anterior ao ledger encontrou apenas 001–007; esta divergência de histórico deve ser tratada separadamente, sem inserir registos manualmente no ledger. Consultas de leitura também confirmaram efeitos de segurança de 014 e campos de 015/016.
O fluxo de eliminação lógica depende de `deleted_at` e `deleted_by`; a migration 013 está incluída na confirmação remota de 008–019.

`docs/drafts/020_atomic_organization_quotas.sql` não faz parte da sequência numerada acima. Em 2026-12-11, o utilizador reportou que a executou no Supabase, mas não sabe se já tinha sido aplicada antes. A presença e as permissões das funções não foram verificadas independentemente. Como o backend deste branch depende dessas RPCs, confirmar a sua definição e permissões com consultas somente de leitura antes de executar qualquer SQL novamente. Não inserir manualmente uma versão no ledger; reconciliar o histórico separadamente.

### Estado de reconciliação pendente

`014_restrict_browser_table_access.sql` remove privilégios e policies das tabelas listadas para `PUBLIC`, `anon` e `authenticated`, mantendo o acesso server-side via `service_role`. O catálogo remoto confirma esses efeitos e RLS activo nas 16 tabelas, mas o ledger não contém versão 014; não reaplicar. A migration 015 e a 016 têm campos presentes, mas também não aparecem no ledger; não reaplicar nem inserir registos manualmente no ledger.

`015_account_lifecycle.sql` acrescenta bloqueio temporário/indeterminado e eliminação lógica de utilizadores. As colunas correspondentes foram confirmadas no schema remoto por consulta de leitura, mas a consulta ao ledger não mostrou a versão 015. Tratar o histórico como divergente; não reaplicar nem inserir registos manualmente no ledger.

`016_organization_archiving.sql` acrescenta marcadores de arquivo e o estado anterior da organização para permitir restauro sem apagar dados ou alterar o estado das filhas. As três colunas correspondentes foram confirmadas no schema remoto por consulta de leitura, mas a consulta ao ledger não mostrou a versão 016. Não reaplicar nem inserir registos manualmente no ledger. A API local que usa estes campos ainda não foi publicada.

## Diagrama ER

```mermaid
erDiagram
  auth_users ||--o| app_profiles : profile
  auth_users ||--o{ user_devices : assignments
  app_profiles {
    uuid user_id PK
    text role
    text display_name
    boolean disabled
    timestamptz blocked_until
    timestamptz deleted_at
    uuid deleted_by FK
    text deletion_reason
    timestamptz created_at
  }
  user_devices {
    uuid user_id PK,FK
    bigint traccar_device_id PK
  }
  fleet_vehicles {
    bigint traccar_device_id PK
    text name
    text plate
    text brand
    text model
    integer year
    text vehicle_type
    text imei
    text owner_name
    text color
    text photo_url
    timestamptz deleted_at
    uuid deleted_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  alerts {
    bigint event_id PK
    bigint device_id
    text type
    timestamptz event_time
    bigint position_id
    text status
    text notes
    jsonb attributes
    uuid acknowledged_by
    timestamptz acknowledged_at
    timestamptz created_at
  }
  action_audit {
    bigint id PK
    text action
    text entity_type
    text entity_id
    uuid user_id FK
    uuid organization_id FK
    jsonb details
    timestamptz created_at
  }
  notifications {
    bigint id PK
    bigint event_id
    bigint device_id
    text type
    text title
    text message
    text status
    timestamptz event_time
    timestamptz created_at
  }
  notification_deliveries {
    bigint id PK
    bigint event_id
    text channel
    text status
    integer attempts
    timestamptz next_attempt_at
    timestamptz last_attempt_at
    timestamptz lease_expires_at
    timestamptz delivered_at
    text last_error
    timestamptz created_at
    timestamptz updated_at
  }
  auth_users ||--o{ action_audit : user
```

## Tabelas

### `app_profiles`

Perfil da aplicação associado ao utilizador de `auth.users`.

Campos: `user_id` PK/FK, `role` com check, `display_name`, `disabled`, `created_at`. Migration 011 acrescenta `session_revoked_at` como marcador de revogação. A migration 015 proposta acrescenta `blocked_until`, `deleted_at`, `deleted_by` e `deletion_reason`; não remove Auth, atribuições, permissões nem histórico ao eliminar logicamente.

### `app_sessions`

Regista os IDs de sessão Supabase observados pela API, com primeira/última utilização e marcador `revoked_at`. A tabela tem RLS activo sem policies para clientes; o backend acede com service role.

### `organization_plans`

Associa cada organização a um plano. A migration 012 atribui `completo` às organizações existentes, cria funções transacionais para criação/atribuição auditada e expõe ao backend apenas a cadeia de planos e a árvore organizacional necessárias para aplicar limites.

O acesso efectivo de cada organização é a interseção dos módulos e o menor limite entre o próprio plano e os planos de todos os antepassados. As funções RPC de hierarquia e de quota são executáveis apenas por `service_role`.

O preset de permissões `completo` é usado por defeito na criação de Owner, mas a definição original da migration 010 não incluía `users.manage`. A migration 018, que acrescenta essa permissão, foi confirmada pelo utilizador como aplicada no remoto; não está pendente. `operacional`, sugerido para Manager, não inclui gestão de utilizadores.

Política RLS permite ao utilizador ler o próprio perfil.

### `user_devices`

Tabela de associação entre utilizadores Supabase e IDs numéricos de dispositivos Traccar.

PK composta `(user_id, traccar_device_id)`. A FK aponta para `auth.users`.

### `fleet_vehicles`

Metadados adicionais dos veículos.

`traccar_device_id` é PK. A integração cria/atualiza esta tabela a partir das operações de veículo. Índices únicos parciais: matrícula normalizada em minúsculas e IMEI não nulo.

Migration 013 acrescenta `deleted_at` e `deleted_by` para eliminação lógica. Os dispositivos são mantidos no Traccar; a API oculta eliminados dos utilizadores que não sejam Programador e preserva as referências históricas. A aplicação foi reportada pelo utilizador, mas não foi verificada independentemente; não reaplicar sem uma confirmação de estado.

A migration 019 acrescenta `speed_limit_kmh` a `fleet_vehicles` e `vehicle_groups`. A coluna foi confirmada por consulta read-only ao Supabase em 2026-12-05. O valor nulo significa que o veículo herda o limite do grupo e, na ausência deste, o padrão global do Traccar.

### `alerts`

Alertas derivados dos eventos do Traccar. `event_id` é PK. Status permitido: `open`, `acknowledged`, `resolved`.

Índices por dispositivo/hora e por status/hora. RLS está ativo. A lógica usa o service-role key; não foi encontrada policy de utilizador para esta tabela.

### `action_audit`

Registo administrativo de ações. `id` é identidade gerada, `user_id` referencia `auth.users` com `on delete set null` e `organization_id` associa novas entradas à organização do responsável para limitar a leitura de owners à sua árvore. A migration 008 adiciona o campo e o índice por organização/data.

Índices por `created_at desc` e `(organization_id, created_at desc)`. Entradas históricas sem `organization_id` só são incluídas na leitura de owner quando foram criadas pelo próprio utilizador.

### `notifications`

Notificações internas derivadas de eventos. `event_id` possui índice único parcial. Status permitido: `unread` ou `read`.

Políticas permitem leitura a developers/owners e utilizadores atribuídos ao dispositivo.

### `notification_deliveries`

Fila de entregas por webhook para `email` ou `whatsapp`. PK gerada; unique `(event_id, channel)`.

Estados: `pending`, `processing`, `delivered`, `failed`. Contém lease e timestamps de retry.

## Constraints e relações externas

O projecto não cria FK de `device_id`/`traccar_device_id` para `fleet_vehicles` ou Traccar em todas as tabelas. IDs são correlacionados por valores numéricos.

`alerts.organization_id` é adicionado pela migration mas não é definido como FK e não aparece na lógica confirmada.
