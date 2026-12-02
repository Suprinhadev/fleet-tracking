# Visão geral do projecto

## Propósito

O sistema de rastreamento permite visualizar e gerir veículos registados no Traccar, aplicar controlo de acesso por utilizador e manter metadados operacionais no Supabase. A arquitectura separa:

- Traccar: dispositivo, posições, viagens, paragens, geofences, comandos e eventos.
- Supabase: utilizadores, perfis, atribuições, metadados da frota, alertas, notificações e auditoria.
- API Node: autenticação, autorização, filtragem, agregação e integração.
- Frontend Next.js: interface e consumo dos dados.

## Público-alvo

- Administradores/gestores de frota.
- Operadores de despacho.
- Visualizadores.
- Programadores/administradores técnicos.

## Utilizadores e hierarquia

O perfil existe em `app_profiles.role`:

1. `developer`
2. `owner`
3. `manager`
4. `dispatcher`
5. `viewer`

`developer` é o único papel com acesso global. `owner` gere a própria organização e as descendentes; `manager`, `dispatcher` e `viewer` dependem das atribuições em `user_devices`, sempre limitadas à organização.

## Módulos principais

- Autenticação e sessão.
- Frota e veículos.
- Posição e mapa.
- Viagens e paragens.
- Alertas.
- Notificações.
- Utilizadores e acessos.
- Geocercas.
- Comandos remotos.
- Auditoria.

## Fluxos gerais

1. Utilizador inicia sessão no Supabase.
2. Frontend obtém o access token e chama `/api/access/me`.
3. Backend valida o token, procura perfil e atribuições.
4. Frontend consulta veículos, posições e módulos conforme papel.
5. Backend filtra dados pela atribuição do utilizador.
6. Eventos do Traccar chegam ao backend por WebSocket.
7. Backend grava alertas/notificações no Supabase e transmite mensagens live por SSE.

## Estado actual

- Implementação funcional do núcleo, confirmada por leitura de código e builds.
- 79 testes unitários passam na última validação local.
- Testes Playwright locais cobrem login simulado e navegação não destrutiva em desktop e 375 px; os fluxos externos são simulados.
- Builds TypeScript e Next.js passam.
- Dependência real de Traccar, Supabase e webhooks não foi validada neste ambiente.
- Integração com rastreador físico não foi confirmada.
- Configuração de produção e credenciais não estão incluídas.

## Limitações actuais

- Os testes end-to-end não validam a API, Supabase, autenticação real ou integrações externas.
- Não há migrações para Traccar; o Docker usa configuração automática.
- Não há configuração automática de deployment nem deployment real validado; a documentação descreve a necessidade de reverse proxy HTTPS.
- Não foi confirmada compatibilidade do protocolo do rastreador real.
- Alguns estados da interface dependem de dados inexistentes ou respostas externas.
- Organizações, planos, permissões granulares e grupos estão implementados no código; a aplicação das migrations 008–012 foi reportada pelo utilizador, mas o estado remoto não foi verificado independentemente.
- A área de viagens permite exportar CSV e imprimir/guardar o relatório como PDF no navegador.
- A ficha do veículo abre num modal, com separadores condicionados por permissões. A validação visual da ficha foi feita no desktop; a verificação móvel autenticada continua pendente.
- O modelo mantém cinco roles fixos, complementados por permissões granulares e limites de plano.
