# API de produção

A API de produção é construída a partir desta release (`prod-release-20261205`), não do branch `main`. Não usar `main` como fonte de build ou deploy da API de produção.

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

## Isolamento de alertas e live

Em alertas e notificações, Developer mantém acesso global; Dono acede apenas aos veículos ativos associados à sua árvore organizacional e os restantes papéis aos dispositivos atribuídos. Reconhecer/resolver um alerta ou marcar uma notificação fora do âmbito de Dono devolve `404`. As permissões e restrições de papel existentes continuam obrigatórias. O estado de leitura da notificação continua partilhado.

`GET /api/positions` usa o mesmo âmbito por dispositivo: Developer global, Dono limitado à árvore organizacional e restantes papéis aos dispositivos atribuídos.

O live aplica as permissões efetivas e só envia eventos com `alerts.view`. O âmbito de Dono é guardado em memória por até 10 segundos e invalidado no processo após alterações de veículos, atribuições ou organizações; consultas em curso anteriores à invalidação não são reutilizadas. Se a consulta falhar, a ligação é fechada. Alterações externas ou realizadas noutro processo só são detetadas após expirar a cache; o comportamento em múltiplos processos não foi validado em ambiente real.

Na edição de veículos, Dono só pode atualizar veículos associados à sua árvore e os campos de organização enviados têm de pertencer a essa árvore. Quando não são enviados, as organizações existentes são preservadas. A atualização de Traccar e dos metadados continua distribuída e não transacional.

Na criação de um veículo, se o Traccar criar o dispositivo mas o registo de metadados falhar, a API responde `502` com `traccarDeviceId`. O dispositivo não é removido automaticamente; é necessária reconciliação antes de voltar a tentar.
