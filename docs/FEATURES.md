# Inventário de funcionalidades

Estados usados:

- **Implementada e funcional**: fluxo confirmado no código e no build/teste, mas não necessariamente validado em produção.
- **Implementada parcialmente**: existe no código mas falta integração, validação ou UX.
- **Não validada**: implementação presente sem validação integrada/externa.
- **UI apenas**: componente visual sem fluxo completo confirmado.
- **Não encontrada**: não existe no código.

## Identidade e acesso

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Login Supabase email/senha | Não validada em integração | `Dashboard.tsx`, `browserSupabase()` | Falta ambiente real/Supabase |
| Logout | Implementada | `signOut` | Não validado externo |
| Perfil e role | Implementada | `auth.ts`, migrations | Provisionamento inicial não documentado |
| Listagem/criação/edição utilizadores | Implementada | `/api/access/users` | Depende de Supabase Auth |
| Desativar utilizador | Implementada parcialmente | `disabled` e logout SSE | Supabase Auth não é invalidado diretamente |
| Atribuição de veículos | Implementada | `user_devices` | Não existe validação contra lista Traccar na edição |
| Permissões granulares e presets | Implementada no código | `/api/access/users/:userId/permissions`, editor no Dashboard | Dependente das migrations e planos configurados |

## Navegação e visão geral

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Página inicial de visão geral | Implementada no código | Centro de comando, estados, relatórios por veículo, alertas e gestão condicionada a permissões | Dados dependem dos módulos permitidos e da integração externa |
| Navegação condicionada por permissões | Implementada no código | Menu lateral, atalhos e estado de secção activa | Não foi validada visualmente em browser autenticado |

## Definições da plataforma

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Consulta de estado da API e canais de webhook | Implementada em modo de leitura para Developer | `/health`, `/api/notifications/channels` e secção Definições | Não altera configurações nem confirma entrega, conectividade Traccar ou estado da base Supabase |

## Frota

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Listar veículos | Não validada em integração | `GET /api/devices` | Depende Traccar/Supabase |
| Criar veículo | Não validada em integração | `POST /api/devices` | Operações entre Traccar/Supabase não são transacionais |
| Editar veículo | Não validada em integração | `PUT /api/devices/:id` | Upsert pode criar metadados incompletos |
| Apagar veículo | Não validada em integração | `DELETE /api/devices/:id` | Remoção parcial possível em falhas |
| Pesquisa/filtros UI | Implementada | `Dashboard.tsx` | Sem backend search |

## Posição e mapa

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Mapa Leaflet | Implementada | `TrackerMap.tsx` | Tile externa OpenStreetMap |
| Refresh REST a cada 10s | Implementada | Dashboard effect | Só 10 segundos; não substitui SSE |
| SSE live | Não validada em integração | `/api/live`, `live.ts` | Reconexão automática não implementada no frontend |
| Estado moving/stationary/stale | Implementada/testada | `position-state.ts` | Taxonomia depende atributos Traccar |
| Fallback visual Maputo | UI estática | coordenadas em Dashboard | Não é localização real |

## Viagens e relatórios

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Viagens hoje/7 dias/custom | Implementada | `loadTrips`, `/api/reports/trips` | Intervalos limitados no backend por permissão/plano; dados reais não validados |
| Paragens | Não validada | `/api/reports/stops` | UI tem placeholders/formatting parcial |
| Rota | Implementada parcialmente | `/api/reports/route` | Frontend pode consumir no mapa? Existe endpoint, uso UI não confirmado |
| Resumo | Implementada parcialmente | `/api/reports/summary` | Endpoint existe; uso principal não confirmado no Dashboard |
| Eventos | Implementada parcialmente | `/api/events` | Endpoint existe; não confirmado uso na UI |

## Alertas

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Recepção por WebSocket | Não validada integração | `connectTraccarSocket` | Requer cookie/Sessão válida |
| Persistência | Implementada no código | `createAlertStore` | RLS não tem policy confirmada |
| Reconhecer/resolver | Implementada/testada parcialmente | endpoint e helper | Falta teste integrado |

## Notificações

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Notificações in-app | Implementada no código | tabela + polling | Entrega real não validada |
| Navegador | Implementada | Notification API | Permissão varia por navegador |
| Email webhook | Implementada parcialmente | configuração | URL configurável, entrega externa não validada |
| WhatsApp webhook | Implementada parcialmente | configuração | URL configurável, entrega externa não validada |

## Geocercas

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Criar círculo/polígono | Implementada no código | Dashboard + endpoint | Compatibilidade WKT real não validada |
| Listar | Implementada no código | `GET /api/geofences` | Não filtradas por veículo na leitura |
| Apagar | Implementada no código | endpoint | Sem confirmação de limpeza de permissões |
| Atribuir veículos | Implementada no código | `/permissions` | Falta endpoint de remoção específico |

## Comandos

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Engine stop seguro | Implementada/testada unitariamente | endpoint + safety helper | Não validado fisicamente |
| Engine resume | Implementada parcialmente | endpoint | Sem safety check explícito |

## Auditoria

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Registro de ações | Implementada no código | `auditAction` | Falha não reversível |
| Consulta | Implementada no código | `GET /api/audit` | Limitado aos últimos 200 |

## Organizações, grupos e planos

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Organizações/tenants | Implementada no código | APIs, migrações e hierarquia de planos | Migrations 011/012 e dados reais ainda por validar |
| Grupos de veículos | Implementada no código | APIs e UI de gestão | Integração real ainda por validar |
| Clientes | Implementada no código | Organizações `customer` e atribuição de veículos | Fluxo externo ainda por validar |
| Revendedores | Não encontrada | Sem modelo/API confirmados | Requer decisão de produto |
| Planos e limites | Implementada localmente | Planos e limites hierárquicos; verificações concorrentes usam RPC transaccional | Migration 020 criada para revisão, não aplicada nem validada em PostgreSQL |
| Permissões granulares por módulo | Implementada no código | Role, preset, ajuste individual e editor | Dependente de configuração por utilizador |

## Playback e relatórios avançados

| Funcionalidade | Estado | Evidência | Limitações |
| --- | --- | --- | --- |
| Playback de viagens por intervalo | Implementada no código | `loadTrips`, `/api/reports/trips` | Sem animação contínua/timeline; integração Traccar não validada |
| Exportação CSV/PDF | Não encontrada | Nenhum endpoint ou botão confirmado | Implementar apenas após permissões |
| Relatório de excesso de velocidade | Não encontrada | Apenas métricas de viagem | Depende dados Traccar reais |
| Relatório de quilometragem | Não encontrada | Não existe agregação dedicada | Pode derivar de distância/odómetro |
| Ficha detalhada de veículo | Implementada parcialmente | Cards/listagem no Dashboard | Sem documentos, histórico dedicado ou tabs completas |
