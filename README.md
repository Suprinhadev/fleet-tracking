# API de produção

A API de produção é construída a partir desta release (`prod-release-20261205`), não do branch `main`. Não usar `main` como fonte de build ou deploy da API de produção.

## CORS

`CORS_ORIGINS` é uma lista separada por vírgulas de origens HTTP(S) exactas, sem caminho ou wildcard. Cada origem do frontend que chama a API directamente no browser tem de estar explicitamente listada. O domínio de produção informado é `https://fleettrackmz.vercel.app`; previews Vercel não são permitidos implicitamente. Um valor vazio ou malformado fecha o acesso CORS a pedidos com `Origin` e regista um aviso; pedidos sem `Origin` continuam permitidos.
