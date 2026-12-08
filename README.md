# API de produção

A API de produção é construída a partir desta release (`prod-release-20261205`), não do branch `main`. Não usar `main` como fonte de build ou deploy da API de produção.

## Viagens em lote

`GET /api/reports/trips/batch?deviceIds=10&deviceIds=11&from=...&to=...` requer `trips.view`, datas ISO com fuso e entre 1 e 50 IDs positivos. IDs repetidos são deduplicados. O limite de reprodução existente aplica-se ao intervalo completo. Developer tem acesso global; os restantes são limitados à sua frota e, para papéis não administrativos, às atribuições individuais. IDs não autorizados são omitidos e nunca consultados no Traccar.

Nas viagens individuais e em lote, a API transmite `maxSpeed` tal como recebido do Traccar: zero permanece numérico e um campo ausente permanece ausente, sem conversão automática para `null`. O frontend converte nós para km/h e apresenta zero ou ausência como `—`.

As rotas individuais `/api/reports/trips`, `/route`, `/stops`, `/summary` e `/api/events` exigem `deviceId` para utilizadores não-developer; pedidos sem veículo devolvem `400` para impedir consultas globais ao Traccar. O veículo indicado tem de pertencer ao âmbito acessível.

Para evitar cruzamento entre Admins nesta etapa, o âmbito exige um único owner na árvore e utiliza `fleet_vehicles.organization_id` como organização principal; uma associação apenas por `customer_organization_id` não concede acesso. Árvores com owners sobrepostos falham fechadas e exigem reconciliação. Até à simplificação posterior, esta regra pode ser mais restritiva do que outras rotas antigas.

O resultado é `{ "tripsByDevice": { "10": [] }, "failedDeviceIds": [11] }`. Cada consulta falhada ou resposta inválida aparece em `failedDeviceIds`, sem total parcial; a API consulta no máximo quatro dispositivos em simultâneo. Falha de verificação do âmbito devolve `503`. A rota GET usa o rate limit de relatórios existente.

## Presets de papel

`GET /api/access/role-presets` e `PUT /api/access/role-presets/:role` exigem Developer ou Dono e `users.manage`. Os papéis editáveis são `manager`, `dispatcher` e `viewer`. O GET devolve `{ organizationId, presets: [{ role, organizationId, source, permissions }] }`, sendo `source` igual a `base`, `default` ou `organization`. O PUT aceita `{ "permissions": ["map.view"], "organizationId": "uuid-opcional" }` e devolve `{ organizationId, role, permissions, affectedUsersCount, permissionsRemoved }`. No GET, `organizationId` é um parâmetro de query.

Dono só pode indicar a própria organização; Developer pode indicar uma organização ou omiti-la para gerir o padrão global. Uma organização descendente indicada por Developer é resolvida ao seu único Dono. Árvores inválidas, sem Dono identificável para edição, ou com Donos sobrepostos falham fechadas. O preset de um Dono aplica-se também às organizações descendentes. Organizações sem preset próprio herdam o padrão global; na ausência deste usam as permissões base anteriores. Editar o padrão global afecta imediatamente as organizações que ainda o herdam.

Uma linha existente em `user_permissions`, incluindo linhas anteriormente criadas a partir de presets genéricos, é sempre tratada como override e não é alterada. Contas sem linha própria herdam dinamicamente o preset; a lista de utilizadores mostra as permissões herdadas. O plano efectivo continua a filtrar as permissões de cada conta. As permissões do pedido têm de constar da lista atribuível, caber no plano do Dono e, no caso de Dono, nas suas próprias permissões efectivas. As restrições de papel existentes continuam aplicáveis.

`affectedUsersCount` conta os perfis daquele papel sem override cujo preset herdado mudou, incluindo descendentes; não representa necessariamente permissões efectivas alteradas após o filtro do plano. A edição, contagem, revogação de sessões da aplicação e registo em `action_audit` são transaccionais. Ao remover permissões, as sessões dos perfis contados são invalidadas e a API fecha as suas ligações SSE locais; adições não encerram ligações. Ligações SSE existentes só recebem permissões adicionadas ao reconectar. A invalidação SSE é local ao processo e não garante fecho imediato noutras instâncias ou se a resposta da transacção se perder. As operações de edição bloqueiam temporariamente escritas nas tabelas de perfis, permissões e sessões para manter a selecção consistente.

Esta versão requer a migration `021_role_presets.sql` antes de utilizar a API alterada; a autenticação de contas sem override depende das funções nela definidas. A migration foi preparada para revisão, não executada nem validada contra uma base real. Confirmar schema e numeração, fazer um dump do Supabase e obter autorização antes de qualquer aplicação; não reaplicar a 015.

As migrations `022_owner_provisioning.sql` e `023_geofence_ownership.sql` também foram apenas preparadas, sem aplicação ou validação numa base real. Geocercas sem propriedade registada ficam inacessíveis a utilizadores não-developer até reconciliação; também são ocultadas se tiverem associações a grupos ou a veículos fora do âmbito do Admin. A criação de um Admin sem organização exige `planId`; a base é criada transaccionalmente depois do Auth e falhas com resultado indeterminado exigem reconciliação manual.

Ao criar um Admin numa organização existente, esta tem de ser uma raiz ativa com plano ativo e sem outro owner na árvore. Os veículos inicialmente atribuídos têm de pertencer a essa árvore. A verificação é repetida na transação que grava o perfil, atribuições e auditoria; falhas confirmadas compensam a conta Auth. As quotas de utilizadores e veículos contam toda a árvore do Admin, incluindo descendentes, e contam veículos pela organização principal. A verificação de quotas antecede a criação e não constitui uma reserva transacional entre pedidos concorrentes.

## Supabase Auth

`SUPABASE_ANON_KEY` é obrigatória para iniciar a API. Configure-a com a chave pública `anon` do projeto Supabase, por exemplo `SUPABASE_ANON_KEY=sua-anon-key`. A API envia-a no cabeçalho `apikey` ao atualizar o perfil autenticado, verificar a password atual e terminar a sessão temporária criada nessa verificação. A revogação das sessões da aplicação usa o cliente administrativo, não esta chave.

## CORS

`CORS_ORIGINS` é uma lista separada por vírgulas de origens HTTP(S) exactas, sem caminho ou wildcard. Cada origem do frontend que chama a API directamente no browser tem de estar explicitamente listada. O domínio de produção informado é `https://fleettrackmz.vercel.app`; previews Vercel não são permitidos implicitamente. Um valor vazio ou malformado fecha o acesso CORS a pedidos com `Origin` e regista um aviso; pedidos sem `Origin` continuam permitidos.

## Grupos de veículos

`GET /api/groups` e `GET /api/groups/:groupId` permitem consultar grupos. Developer tem âmbito global; Dono fica limitado à sua árvore de organizações; Gestor e Dispatcher também ficam limitados aos veículos autorizados. As operações de criação e edição continuam restritas a Developer e Dono.

`POST /api/groups` aceita `organizationId`, `name`, `description` opcional e `deviceIds` opcional. `PUT /api/groups/:groupId` actualiza dados e, se enviado, substitui a lista de veículos; `PUT /api/groups/:groupId/devices` mantém-se para substituir apenas essa lista. Um veículo já atribuído a outro grupo devolve `409 Conflict`; as alterações são auditadas com a organização do grupo.

## Overview de utilizador

`GET /api/access/users/:userId/overview` exige autenticação, papel Developer ou Dono e `users.manage`. Developer tem âmbito global; Dono vê apenas utilizadores não Developer da sua própria organização, tal como em `GET /api/access/users`. IDs inválidos devolvem `400` e utilizadores inexistentes ou fora do âmbito devolvem `404`.

A resposta inclui perfil, contacto e WhatsApp, organização, estado de bloqueio e veículos atribuídos visíveis. Sem `vehicles.view`, `vehicles` é `[]` e `vehiclesRestricted` é `true`; caso contrário é `false`. A lista `recentAudit` contém até 20 ações recentes do utilizador como ator ou entidade `user`, respeitando o âmbito de auditoria existente; sem `audit.view` é `[]`. Os detalhes das ações não são incluídos.

## Ciclo de vida de utilizadores

`GET /api/access/users` requer `users.manage` e inclui `status` (`active`, `disabled`, `deleted`), `blockedUntil`, `deletedAt`, `deletedBy` e `deletionReason`. Developer tem âmbito global; Dono vê a própria organização, excluindo Developer. Outros papéis autorizados vêem a própria conta e papéis inferiores na mesma organização. O campo `disabled` reflecte o estado efectivo. Uma desactivação com prazo expirado é considerada activa sem alterar o registo; eliminação prevalece.

Cada utilizador visível inclui também `deletionRequestPending` (booleano), consultado apenas para os IDs do âmbito da listagem. Não expõe motivo nem identidade do solicitante. Se a consulta dos pedidos falhar, a listagem devolve erro em vez de indicar que não há pedidos.

Developer, ou outro papel com `users.manage`, pode usar `POST /api/access/users/:userId/block`, `/unblock` e `/delete`. O âmbito é o mesmo da listagem, excepto que ninguém pode actuar sobre si próprio. `users.manage` já existe na lista de permissões atribuíveis; o plano da organização continua a limitar a permissão efectiva. `block` aceita `{ "blockedUntil": "2030-01-01T12:00:00Z" }`, `{ "blockedUntil": null }` para prazo indeterminado, ou `{ "durationDays": 1 }` (1–365, ou `null`); a data deve incluir fuso horário e estar no futuro. A edição anterior com `disabled` também aplica estas regras.

`delete` exige `{ "reason": "motivo" }` com 3–500 caracteres. Developer elimina directamente; outros papéis autorizados recebem `202` e criam um pedido pendente, sem eliminar. Apenas Developer pode consultar `GET /api/access/deletion-requests` e decidir com `POST /api/access/deletion-requests/:requestId/approve` ou `/reject`. Aprovar elimina a conta e sincroniza Auth e sessões; rejeitar não altera a conta. Não há integração com a lista de notificações de eventos: o endpoint dedicado é a fonte dos pedidos pendentes. Se o papel ou a organização do alvo mudar entretanto, o pedido não pode ser aprovado e deve ser rejeitado. `POST /api/access/users/:userId/restore` é exclusivo de Developer e também exige `{ "reason": "motivo" }`. Restauro limpa a eliminação e o bloqueio; não apaga contas Auth, atribuições ou histórico.

A criação e decisão de pedidos e as alterações de estado gravam a auditoria na mesma transacção SQL; falhas de sincronização posteriores do Auth/sessões são devolvidas explicitamente e não revertem a decisão. O registo do pedido e o da decisão são separados e incluem ator, alvo e motivo. Uma resposta de erro de rede pode deixar incerto se a transacção foi aplicada: consulte pedido, perfil e auditoria antes de repetir.

O perfil e as sessões da aplicação são invalidados, e as ligações SSE locais são fechadas. O Supabase Auth recebe um `ban_duration` até ao prazo solicitado ou `876000h` (100 anos, não infinito) para bloqueio indeterminado e eliminação; reactivação e restauro usam `none`. O prazo do Auth é relativo ao momento em que recebe o pedido e pode diferir ligeiramente do timestamp no perfil. Tokens emitidos antes do fim de bloqueios temporários continuam invalidados após a expiração. Contas já desactivadas antes desta versão não são sincronizadas automaticamente com o ban do Auth; é necessário reconciliá-las por procedimento autorizado.

Estas operações atravessam Auth e base de dados e não são transaccionais. Falhas devolvem erro explícito e podem deixar estado parcial: conferir os campos `partial`, `authBanFailed` e `sessionRevocationFailed` e reconciliar perfil, Auth e sessões antes de considerar a operação concluída. A repetição de `block`, `delete` ou `unblock` permite tentar novamente a sincronização; após falha do Auth no restauro, use `unblock` para reconciliar, e para falha de sessões use a revogação administrativa de sessões. Falhas de rede podem deixar incerto se a alteração no Auth foi aplicada. A invalidação SSE e a exclusão mútua são locais ao processo; não se garante fecho imediato noutras instâncias ou por alterações directas na base. Refresh tokens não são fisicamente apagados pela revogação de sessões da aplicação.

Esta versão requer as colunas da migration 015, a infraestrutura de sessões da 011 e a nova `supabase/migrations/020_user_deletion_requests.sql`. A 015 não foi alterada nem reaplicada: documentação prévia refere colunas já presentes e ledger divergente. A 020 foi apenas preparada e tem de ser revista e aplicada com autorização antes de usar estes fluxos; confirmar primeiro o schema e histórico, incluindo possíveis conflitos de numeração. Nenhuma verificação remota nem integração Auth real foi efectuada nesta etapa.

## Isolamento de alertas e live

Em alertas e notificações, Developer mantém acesso global; Dono acede apenas aos veículos ativos associados à sua árvore organizacional e os restantes papéis aos dispositivos atribuídos. Reconhecer/resolver um alerta ou marcar uma notificação fora do âmbito de Dono devolve `404`. As permissões e restrições de papel existentes continuam obrigatórias. O estado de leitura da notificação continua partilhado.

`GET /api/positions` usa o mesmo âmbito por dispositivo: Developer global, Dono limitado à árvore organizacional e restantes papéis aos dispositivos atribuídos.

O live aplica as permissões efetivas e só envia eventos com `alerts.view`. O âmbito de Dono é guardado em memória por até 10 segundos e invalidado no processo após alterações de veículos, atribuições ou organizações; consultas em curso anteriores à invalidação não são reutilizadas. Se a consulta falhar, a ligação é fechada. Alterações externas ou realizadas noutro processo só são detetadas após expirar a cache; o comportamento em múltiplos processos não foi validado em ambiente real.

Na edição de veículos, Dono só pode atualizar veículos associados à sua árvore e os campos de organização enviados têm de pertencer a essa árvore. Quando não são enviados, as organizações existentes são preservadas. A atualização de Traccar e dos metadados continua distribuída e não transacional.

Na criação de um veículo, se o Traccar criar o dispositivo mas o registo de metadados falhar, a API responde `502` com `traccarDeviceId`. O dispositivo não é removido automaticamente; é necessária reconciliação antes de voltar a tentar.
