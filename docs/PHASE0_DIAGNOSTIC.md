# Fase 0 — Auditoria e diagnóstico

Este documento aplica o diagnóstico solicitado pelo prompt mestre. Serve como entrega da Fase 0. Nenhuma implementação de fase posterior foi realizada.

## Resumo da arquitectura actual

- Frontend: Next.js 16, React 19 e TypeScript em `web/`.
- Backend: Express 5 e TypeScript em `src/`.
- Rastreamento: Traccar 6.17 via REST, Basic Auth e WebSocket.
- Aplicação: Supabase para Auth, perfis, atribuições, metadados, alertas e notificações.
- Mapas: Leaflet/React-Leaflet com tiles OpenStreetMap.
- Deployment existente: referências indicam Vercel para frontend/API, mas não existe configuração Vercel confirmada no repositório.
- Docker: Traccar + PostgreSQL 17; API também possui Dockerfile/Compose.

## Funcionalidades confirmadas no código

| Área | Estado | Evidência |
| --- | --- | --- |
| Login/logout | Implementado, integração real não validada | Supabase Auth no Dashboard |
| Dashboard do mapa | Implementado no código | `Dashboard.tsx`, `TrackerMap.tsx` |
| Lista/pesquisa de veículos | Implementado no código | `GET /api/devices` e UI |
| CRUD de veículos | Implementado no código | Rotas `/api/devices` |
| Posições live | Implementado no código | REST 10s + SSE |
| Viagens | Implementado parcialmente | `/api/reports/trips`, normalização e UI |
| Paragens | Implementado parcialmente | `/api/reports/stops` e UI |
| Alertas | Implementado no código | Supabase/Traccar WebSocket |
| Geocercas | Implementado no código | REST Traccar/WKT |
| Utilizadores | Implementado no código | Supabase Auth Admin, perfis e atribuições |
| Auditoria | Implementado no código | `action_audit` e `/api/audit` |
| Bloqueio de motor | Implementado/testado unitariamente | Safety check no backend |

## Funcionalidades não encontradas

| Área | Estado real |
| --- | --- |
| Grupos | Não encontrado |
| Organizações/clientes | Não encontrado; existe apenas `organization_id` não utilizado |
| Playback/histórico animado | Não encontrado |
| Exportação CSV/PDF/XLSX | Não encontrada |
| Relatório separado de excesso de velocidade | Não encontrado |
| Relatório separado de quilometragem | Não encontrado |
| Ficha detalhada de veículo com documentos | Não encontrada |
| Gestão de grupos por utilizador | Não encontrada |
| Planos e limites | Não encontrados |
| Permissões granulares por módulo | Não encontradas |
| Reset/recovery de password pela UI | Não confirmado |
| Suspender/reativar e eliminar utilizador | Suspender/desativar existe; recuperação/removal não confirmado |
| White-label/revendedores | Não encontrado |
| Faturação | Não encontrado |
| Manutenção/combustível | Não encontrado |
| App móvel | Não encontrado |

## Problemas reportados no prompt — validação contra código

### Viagens com dados inválidos

Confirmado: `normalizeTripReports` valida campos e marca cada viagem inconsistente. Viagens inválidas são excluídas dos totais.

### Velocidade média superior à máxima

Confirmado como validação de integridade: quando `maxSpeed < averageSpeed - 0.5`, a viagem é marcada inválida. Não foi confirmado se o relatório real apresenta o problema.

### Velocidade máxima igual a zero com movimento

O código não corrige esse campo. Conserva o valor informado pelo Traccar e marca a viagem inválida apenas em casos gerais. Não confirmado com dados reais.

### Telemetria

O Dashboard lê alguns atributos: movimento, distância total, nível de bateria, satélites e RSSI. Ignition/ACC usa `attributes.ignition`, mas não existe normalização dedicada. Não foi confirmada presença/qualidade dos dados reais.

### Matrículas, marca, modelo e proprietário

Campos existem em `fleet_vehicles` e no formulário de veículo. O dashboard apresenta "Não definido" ou "Matrícula não definida" quando vazios.

### Divergência de posição entre sistemas

Não há medição/normalização de divergência. O sistema usa Traccar como fonte e não compara com aplicação do fabricante.

### Atualização do mapa

REST atualiza a cada 10 segundos e SSE pode chegar por WebSocket; não foi confirmado em ambiente real. A UI não implementa reconexão automática do SSE.

### Playback

Não existe. O endpoint de rota existe, mas não há interface de timeline/reprodução.

### Consumo de mapas/geocoding

Não há geocoding nem orçamento de chamadas implementado. Leaflet usa tiles do OpenStreetMap diretamente.

### Isolamento entre utilizadores

Existe filtragem backend por `user_devices` para utilizadores não administradores. Existem riscos: `organization_id` não é aplicado, RLS de alertas não possui policy encontrada e utilizadores sem perfil podem receber fallback.

## Prioridades

1. Isolar dados por organização/tenant antes de evoluir a UI.
2. Validar contra Supabase e Traccar reais.
3. Corrigir RLS e fallback de utilizadores.
4. Confirmar telemetria real e normalizar campos.
5. Corrigir ou confirmar viagens/velocidades com dados reais.
6. Adicionar playback só após estabilizar posições históricas.
7. Adicionar exportação após existir autorização granular.
8. Implementar grupos, organizações e planos por fases.

## Riscos de segurança

- `SUPABASE_SERVICE_ROLE_KEY` e `TRACCAR_PASSWORD` só podem permanecer no backend.
- CORS permite todos os subdomínios `*.vercel.app`.
- Alertas usam RLS ativo sem policy de utilizador encontrada.
- `organization_id` não cria isolamento real.
- Não há MFA, lockout/rate limit ou sessões administrativas confirmadas.
- Engine stop depende de posição recente, mas o relé real não é garantido.

## Riscos de alteração da base de dados

- Não alterar migrations aplicadas.
- Não assumir que `organization_id` é suficiente para tenant isolation.
- Não criar FKs sem confirmar IDs Traccar/Supabase reais.
- Não criar tabelas de grupos/permissões antes de aprovar o modelo.
- Preservar dados e testar migrations em ambiente temporário.

## Proposta de arquitectura para evolução

- Usar hierarquia flexível: plataforma -> dono/revendedor -> organizações -> utilizadores -> grupos -> veículos.
- Separar políticas por organização e utilizador.
- Substituir roles fixos como modelo único por roles base + permissões granulares.
- Manter Traccar como fonte externa de dispositivos/telemetria.
- Usar Supabase como camada de identidade, tenants, permissões e auditoria.
- Introduzir APIs de grupos, clientes, planos e playback somente em fases aprovadas.
- Não implementar revendedores/white-label como schema rígido na Fase 1.

## Roadmap das fases seguintes

1. Segurança, dados e correção da base.
2. Organizações, clientes, grupos e veículos.
3. Sistema de permissões e planos.
4. Utilizadores, passwords e sessões.
5. Navegação e visão geral.
6. Mapa e playback.
7. Ficha detalhada do veículo.
8. Auditoria administrativa.
9. Relatórios/exportações.
10. Design.
11. Definições da plataforma.
12. Testes e deployment.

## Plano curto da primeira fase

### Estado atual

O sistema possui role-based filtering por dispositivo, mas não possui modelo multi-organização nem permissões granulares.

### Alterações propostas

Aguardar confirmação para implementar:

- Modelo de organizações/tenants.
- Relação entre utilizadores, organizações e veículos.
- RLS consistente.
- Correções de integridade de viagens.
- Normalização de telemetria.

### Ficheiros/tabelas a avaliar

- `src/auth.ts`
- `src/permissions.ts`
- `src/server.ts`
- `supabase/migrations/*`
- `web/components/Dashboard.tsx`

Estes ficheiros foram preparados nesta fase, mas nenhuma migration foi aplicada a dados reais.
