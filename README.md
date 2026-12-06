# API de produção

A API de produção é construída a partir desta release (`prod-release-20261205`), não do branch `main`. Não usar `main` como fonte de build ou deploy da API de produção.

## CORS

`CORS_ORIGINS` é uma lista separada por vírgulas de origens HTTP(S) exactas, sem caminho ou wildcard. Cada origem do frontend que chama a API directamente no browser tem de estar explicitamente listada. O domínio de produção informado é `https://fleettrackmz.vercel.app`; previews Vercel não são permitidos implicitamente. Um valor vazio ou malformado fecha o acesso CORS a pedidos com `Origin` e regista um aviso; pedidos sem `Origin` continuam permitidos.

## Grupos de veículos

`GET /api/groups` e `GET /api/groups/:groupId` permitem consultar grupos. Developer tem âmbito global; Dono fica limitado à sua árvore de organizações; Gestor e Dispatcher também ficam limitados aos veículos autorizados. As operações de criação e edição continuam restritas a Developer e Dono.

`POST /api/groups` aceita `organizationId`, `name`, `description` opcional e `deviceIds` opcional. `PUT /api/groups/:groupId` actualiza dados e, se enviado, substitui a lista de veículos; `PUT /api/groups/:groupId/devices` mantém-se para substituir apenas essa lista. Um veículo já atribuído a outro grupo devolve `409 Conflict`; as alterações são auditadas com a organização do grupo.
