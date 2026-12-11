# Referência da API

Todas as URLs abaixo são relativas à origem de `NEXT_PUBLIC_FLEET_API_URL`.

## Convenções

- Endpoints autenticados exigem `Authorization: Bearer <Supabase access token>`.
- Roles listadas são as únicas permitidas.
- Respostas de erro são normalmente JSON.
- Códigos comuns: `400`, `401`, `403`, `404`, `409`, `500`, `502`, `503`.
- Pedidos em `/api` estão sujeitos ao limite de 120 por minuto e por IP; preflight `OPTIONS` não conta.

## Health

### `GET /health`

Sem autenticação.

Verifica a disponibilidade da API e consulta Traccar e a base de dados. A resposta contém apenas estados, sem URLs ou credenciais:

```json
{
  "status": "ok",
  "checks": {
    "traccar": "ok",
    "database": "ok"
  }
}
```

Uma dependência indisponível produz `status: "degraded"` e HTTP `503`; as verificações de Traccar e base de dados indicam `ok` ou `failed`. A interface mostra `Não configurado` quando a URL da API não está definida no frontend; a API requer configuração destas dependências para arrancar.

## Planos e permissões

### `GET /api/plans`

Developer apenas.

Lista os planos, módulos e limites configurados.

### `PUT /api/plans/:planId`

Developer apenas.

Campos opcionais: `name`, `status`, `modules`, `limits`.

### `PUT /api/organizations/:organizationId/plan`

Developer apenas.

```json
{ "planId": "uuid" }
```

Só aceita planos activos; grava auditoria transaccional e invalida os canais live da árvore.

### `PUT /api/access/users/:userId/permissions`

Developer ou owner da organização do utilizador ou de uma descendente. Atualiza preset, permissões gerais/sensíveis e limite pessoal de reprodução. O plano e os limites dos antepassados continuam a prevalecer.

```json
{
  "preset": "operacional",
  "permissions": ["map.view", "vehicles.view", "trips.view"],
  "sensitivePermissions": [],
  "playbackMaxDays": 7
}
```

## Segurança de contas

### `POST /api/access/users/:userId/password`

Developer ou owner autorizado à organização do utilizador.

Body:

```json
{ "password": "mínimo 12 caracteres" }
```

Altera a password no Supabase Auth e encerra o canal live da conta.

### `POST /api/access/users/:userId/recovery-email`

Developer ou owner autorizado à organização do utilizador.

Envia email de recuperação do Supabase para o email da conta. Não devolve token ou link.

### `POST /api/access/users/:userId/revoke-sessions`

Developer ou owner autorizado à organização do utilizador.

Marca como revogadas as sessões Supabase anteriormente observadas pela API, invalida access tokens emitidos antes do marcador e fecha o canal SSE. Exige a migration `011_session_revocation.sql`. Não apaga fisicamente os refresh tokens no Supabase Auth; sessões nunca observadas pela API não são conhecidas até fazerem uma chamada.

### `POST /api/access/users/:userId/block`

Developer ou owner dentro do âmbito organizacional. Não permite bloquear a própria conta nem contas `developer`.

Body: `{ "durationDays": 1 }` até `{ "durationDays": 365 }`, ou `{ "durationDays": null }` para bloqueio indeterminado. Invalida sessões observadas e fecha SSE. O Bloqueio temporário expira automaticamente; requer as colunas da migration `015_account_lifecycle.sql`. Elas existem no schema remoto, mas o ledger consultado não mostra a versão 015; não reaplicar.

### `POST /api/access/users/:userId/unblock`

Developer ou owner dentro do âmbito organizacional. Remove um bloqueio activo, invalida sessões e fecha SSE.

### `POST /api/access/users/:userId/delete`

Developer apenas. Body: `{ "reason": "motivo obrigatório" }` (3–500 caracteres). Faz eliminação lógica, preservando a identidade Supabase Auth, email e dados relacionados; não apaga fisicamente nem altera cascatas.

### `POST /api/access/users/:userId/restore`

Developer apenas. Restaura uma conta logicamente eliminada, limpa os marcadores de eliminação e bloqueio e invalida as sessões anteriores.

## Módulos e limites

Rotas de módulo exigem a permissão efectiva correspondente, além das restrições de role. Sem plano activo, ou quando um antepassado está suspenso/sem plano, a API bloqueia o módulo com mensagem de suporte. Developer não é limitado por planos.

Limites de veículos, utilizadores e organizações-filhas são contados no total da árvore ao criar recursos por Owner. A organização-mãe limita módulos e quotas de todas as filhas. O backend faz uma verificação rápida antes da operação, mas a decisão final é repetida na mesma transacção SQL que cria ou associa o recurso, com bloqueio da raiz da árvore; pedidos concorrentes não podem ultrapassar o limite. Developer continua sem quotas.

## Organizações

### `GET /api/organizations`

Developer ou owner com `users.manage`. Developer recebe todas; owner recebe a organização-mãe e as descendentes.

### `POST /api/organizations`

Developer ou owner com `users.manage`. Developer deve incluir `planId`; Owner não pode escolher plano e a filha herda automaticamente o plano activo da organização-mãe. Criação, atribuição do plano, auditoria e, para Owner, verificação atómica da quota de organizações são efectuadas na mesma transacção.

Body:

```json
{
  "name": "Empresa A",
  "kind": "customer",
  "parentId": "uuid-opcional",
  "planId": "uuid-obrigatório-para-developer",
  "contactName": "Responsável",
  "email": "cliente@example.test",
  "phone": "+258000000000",
  "nuit": "000000000",
  "status": "active"
}
```

### `PUT /api/organizations/:organizationId`

Developer ou owner da organização. Campos opcionais: nome, tipo, parentId, contacto, email, telefone, NUIT, logo e status.

Uma organização arquivada não pode ser reactivada por esta rota; use a rota de restauro.

### `POST /api/organizations/:organizationId/archive`

Developer ou owner autorizado com `users.manage`; Owner não pode arquivar a própria organização principal. Marca apenas a organização indicada como arquivada e suspensa, preservando todos os registos e o estado das filhas. O bloqueio do plano na organização-mãe também bloqueia temporariamente o acesso da árvore. Não apaga dados. Requer a migration `016_organization_archiving.sql`.

### `POST /api/organizations/:organizationId/restore`

Developer ou owner autorizado com `users.manage`. Remove o marcador de arquivo e restaura o estado anterior (`active` ou `suspended`). As filhas e dados relacionados não são alterados. Requer a migration `016_organization_archiving.sql`.

## Grupos de veículos

### `GET /api/groups`

Developer ou owner. Aceita `?organizationId=<uuid>` opcional.

### `POST /api/groups`

Developer ou owner da organização.
Para Owner, a validação de quota e a alteração da organização/histórico da atribuição são atómicas na base de dados.

```json
{
  "organizationId": "uuid",
  "name": "Distribuição",
  "description": "Opcional",
  "deviceIds": [10, 11]
}
```

### `PUT /api/groups/:groupId`

Atualiza nome e descrição.

### `PUT /api/groups/:groupId/devices`

Substitui os veículos associados ao grupo.

```json
{ "deviceIds": [10, 11] }
```

### `POST /api/devices/:deviceId/assignment`

Developer ou owner da organização.

```json
{
  "organizationId": "uuid",
  "responsibleUserId": "uuid-opcional",
  "reason": "Motivo opcional"
}
```

## Dispositivos

### `GET /api/devices`

Autenticação. Filtra pelo perfil/atribuições.

Retorna dispositivos Traccar enriquecidos com metadados de `fleet_vehicles`.
Aceita `?includeDeleted=true` apenas para Programador; os restantes utilizadores recebem apenas veículos activos.

### `POST /api/devices`

Developer ou owner.

Body:

```json
{
  "name": "Veículo 1",
  "plate": "MPT-000-MC",
  "brand": "Toyota",
  "model": "Hilux",
  "year": 2026,
  "vehicleType": "car",
  "imei": "123456789012345",
  "ownerName": "Cliente",
  "color": "Branco",
  "photoUrl": "https://example.test/vehicle.jpg",
  "speedLimitKmh": 90
}
```

Cria no Traccar e depois executa uma transacção SQL que valida a quota de Owner e insere os metadados. Se essa transacção falhar, a API tenta remover o dispositivo recém-criado no Traccar; uma falha dessa compensação é devolvida explicitamente. A operação continua sem transacção distribuída.
Para `owner`, `organizationId` e `customerOrganizationId` (quando informados) têm de pertencer à sua árvore organizacional.
`speedLimitKmh` é opcional, inteiro entre 1 e 300; é guardado na coluna `speed_limit_kmh` da migration 019 e enviado ao Traccar como atributo `speedLimit` em nós. Limite individual tem precedência sobre o limite do grupo; sem limite explícito, aplica-se o padrão global configurado no Traccar.

### `PUT /api/devices/:deviceId`

Developer ou owner. Campos opcionais do mesmo conjunto acima. Enviar `speedLimitKmh: null` remove o limite individual e volta a herdar o do grupo.

Atualiza Traccar e faz upsert em `fleet_vehicles`.
Para `owner`, `organizationId` e `customerOrganizationId` (quando informados) têm de pertencer à sua árvore organizacional.
Quando `speedLimitKmh` é enviado, a auditoria usa `vehicle_speed_limit_updated` e regista os valores anterior e novo; alterações de outros campos mantêm `vehicle_updated`.

### Grupos e limites de velocidade

`POST /api/groups` aceita `speedLimitKmh` opcional (inteiro de 1 a 300 km/h ou `null`). `PUT /api/groups/:groupId` atualiza o limite e propaga-o aos membros sem limite individual; `PUT /api/groups/:groupId/devices` recalcula os limites dos membros adicionados e removidos. Requerem as permissões de grupo já indicadas para cada rota. As alterações são auditadas.

Os limites são enviados ao Traccar por dispositivo como `attributes.speedLimit` em nós. O limite do veículo prevalece sobre o do grupo. A migration 019 foi confirmada pelo utilizador como aplicada no remoto em 2026-12-05, e a existência da coluna foi confirmada por consulta read-only ao Supabase. O backend que serve a aplicação também precisa de incluir suporte a `speedLimitKmh`.

### `DELETE /api/devices/:deviceId`

Developer ou owner. Marca `deleted_at`/`deleted_by`, preserva o dispositivo no Traccar e mantém o histórico. Requer migration 013. Resposta `204`.

### `POST /api/devices/:deviceId/restore`

Programador apenas. Limpa os marcadores de eliminação lógica; requer migration 013.

## Posições e relatórios

### `GET /api/positions`

Autenticação.

Query: `deviceId?`, `from?`, `to?`, todas com data ISO offset/UTC para relatórios. Developer pode consultar posições de todos os veículos; os restantes recebem apenas posições de veículos activos dentro do seu âmbito de acesso.

### `GET /api/reports/route`

Autenticação. Query obrigatória: `deviceId`, `from`, `to`.

Retorna relatório de rota do Traccar.

### `GET /api/events`

Autenticação. Query obrigatória: `deviceId`, `from`, `to`.

Retorna eventos do Traccar.

### `GET /api/reports/trips`

Autenticação. Query: `deviceId`, `from`, `to`. Cache privado de 15 segundos.

### `GET /api/reports/trips/batch`

Autenticação. Query: `deviceIds` repetido para cada veículo (2–50 IDs únicos), `from`, `to`. Cada ID é verificado contra o âmbito de acesso do utilizador. A resposta contém `tripsByDevice` indexado por ID e `failedDeviceIds` para relatórios que falharem individualmente. Respostas vazias do Traccar são preservadas como listas vazias. Cache privado de 15 segundos.

### `GET /api/reports/stops`

Autenticação. Query: `deviceId`, `from`, `to`. Cache privado de 15 segundos.

### `GET /api/reports/summary`

Autenticação. Query: `deviceId`, `from`, `to`, `daily=true|false`.

As exportações CSV e imprimível/PDF da área de viagens são geradas no frontend a partir dos relatórios já carregados; não foi adicionada uma rota de exportação.

## Alertas

### `GET /api/alerts`

Autenticação. Developer recebe todos; os restantes recebem apenas alertas de veículos activos dentro do seu âmbito de acesso.

### `POST /api/alerts/:eventId/ack`

Developer, owner ou manager.

Body:

```json
{ "status": "acknowledged", "notes": "Texto opcional" }
```

Status permitido: `acknowledged` ou `resolved`.

Erros: `404` não encontrado, `403` sem acesso ao veículo, `409` transição inválida.

## Geocercas

### `GET /api/geofences`

Developer, owner ou manager. Owner e manager recebem apenas geocercas associadas aos seus veículos autorizados.

### `POST /api/geofences`

Developer ou owner.

Body:

```json
{
  "name": "Depósito",
  "description": "Opcional",
  "area": "CIRCLE (-25.86,32.54,500)",
  "calendarId": 1,
  "deviceIds": [10, 11]
}
```

`deviceIds` obrigatório com pelo menos um elemento.

### `DELETE /api/geofences/:geofenceId`

Developer ou owner. Resposta `204`.

### `POST /api/geofences/:geofenceId/devices`

Developer ou owner. Body:

```json
{ "deviceIds": [10, 11] }
```

## Comandos

### `POST /api/devices/:deviceId/commands`

Developer ou owner.

Body:

```json
{"type": "engineStop", "confirmation": "CONFIRMAR", "reason": "Motivo obrigatório"}
```

Tipos: `engineStop`, `engineResume`. Ambos exigem `confirmation="CONFIRMAR"` e motivo obrigatório. Para `owner`, `engineStop` exige posição dos últimos 10 minutos, velocidade válida e ausência de movimento; `developer` pode ignorar estas verificações de telemetria. O pedido continua a ser auditado.

## Auditoria

### `GET /api/audit`

Developer, Owner, Manager ou Dispatcher com `audit.view`. Os filtros de data, paginação e visibilidade são aplicados no servidor.

Developer consulta a auditoria global. Owner consulta ações próprias e registos da sua árvore organizacional. Manager e Dispatcher precisam de `audit.view`; recebem apenas ações próprias e registos associados aos veículos atribuídos. Viewer não tem acesso. A filtragem é aplicada no servidor; a resposta inclui o nome público do responsável e redige valores de campos sensíveis nos detalhes.

Filtros opcionais: `from` e `to` (data/hora ISO com fuso), `entity` (`alert`, `geofence`, `group`, `organization`, `plan`, `user` ou `vehicle`), `entityId` (ID numérico, apenas para `entity=vehicle`), `userId` (UUID do responsável que executou as acções), `page` (1-based) e `pageSize` (1–100, predefinição 50). `userId` acrescenta um filtro à mesma autorização e âmbito organizacional server-side, não os substitui. A resposta devolve `entries`, `page`, `pageSize`, `total` e `totalPages`.

## Utilizadores e acesso

### `GET /api/access/me`

Autenticação. Retorna o utilizador da aplicação com role, nome e IDs atribuídos.

### `GET /api/access/me/profile`

Autenticação. Retorna os dados do perfil da sessão autenticada (`id`, `userId`, `email`, `displayName`, `role`, `organizationId`, `organizationName`, `contact`, `whatsapp` e `emailVerificationRequired`). A resposta limita-se aos dados do próprio utilizador e não inclui segredos.

### `GET /api/access/users`

Developer ou owner. Lista utilizadores Auth/Supabase enriquecidos com perfil, atribuições e permissões, incluindo `blockedUntil`, `deletedAt` e `deletionReason`. Owner recebe apenas utilizadores da própria árvore organizacional; Developer recebe todos.

### `POST /api/access/users`

Developer ou owner.

```json
{
  "email": "user@example.test",
  "password": "REPLACE_WITH_SECRET",
  "displayName": "Utilizador",
  "role": "manager",
  "organizationId": "uuid",
  "deviceIds": [10, 11],
  "preset": "operacional",
  "permissions": [],
  "sensitivePermissions": [],
  "playbackMaxDays": 7
}
```

Senha mínima 12 caracteres. A criação aceita apenas os roles `owner` e `manager`; contas existentes `dispatcher` e `viewer` continuam suportadas, mas já não podem ser criadas por esta rota. Developer e Owner autorizado podem criar contas; Manager não pode aceder à rota, mesmo que receba uma permissão individual `users.manage`. A API sempre associa o utilizador a uma organização: Developer deve enviar `organizationId`; Owner pode omiti-lo para usar a organização principal da sessão ou indicar uma descendente autorizada. Sem organização válida a API responde `400` antes de criar a conta. Os veículos atribuídos têm de pertencer à organização escolhida. Para Owner, quota, perfil, atribuições e permissões são gravados numa só transacção; se a quota concorrente for excedida, a API tenta remover a conta Auth recém-criada. O preset é opcional (`consulta`, `operacional`, `completo`); a interface sugere `operacional` para Manager e `completo` para Owner, e só mostra `completo` para Owner. As listas de permissões e o limite de playback também podem ser definidos no pedido. O preset `completo` recebe `users.manage` pela migration `018_owner_permission_preset.sql`, cuja aplicação remota foi confirmada pelo utilizador em 2026-12-05.

### `PUT /api/access/users/:userId`

Developer ou owner.

Campos opcionais:

```json
{
  "displayName": "Novo nome",
  "role": "viewer",
  "disabled": true,
  "deviceIds": [10]
}
```

`disabled` continua disponível para compatibilidade e representa bloqueio indeterminado quando definido como `true`; alterações invalidam sessões. Contas eliminadas logicamente têm de ser restauradas antes da edição.

## Intervalos históricos

`GET /api/positions`, `/api/reports/route`, `/api/reports/trips`, `/api/reports/stops`, `/api/reports/summary` e `/api/events` validam os intervalos no backend. Reprodução histórica exige `playback.view`; o início do intervalo respeita o menor limite pessoal/plano em dias de calendário de Moçambique. Sem `playback.view`, só é permitido consultar o dia actual. Intervalos incompletos em `/api/positions` são rejeitados.

## Notificações

### `GET /api/notifications/channels`

Autenticação. Indica flags de canal configurado.

### `GET /api/notifications`

Autenticação. Administradores recebem todas; restantes recebem apenas de IDs atribuídos.

### `POST /api/notifications/:notificationId/read`

Autenticação. Marca como lida se o utilizador puder ver o dispositivo.

## Live

### `GET /api/live`

Autenticação. Stream SSE. Mensagens `data: JSON` podem conter `devices`, `positions`, `events`, `accessChanged` ou `accessRevoked`.
