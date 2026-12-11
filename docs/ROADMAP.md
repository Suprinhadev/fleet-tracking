# Roadmap recomendado

Este ficheiro contém recomendações minhas; não representa prioridades já decididas pelo proprietário do projecto.

## Fases do prompt mestre

As fases seguintes devem ser implementadas uma de cada vez e requerem confirmação antes de alterações:

1. Segurança, dados e correção da base.
2. Organizações, clientes, grupos e veículos.
3. Permissões granulares e planos.
4. Utilizadores, password reset e sessões.
5. Navegação e visão geral.
6. Mapa e playback.
7. Ficha detalhada do veículo.
8. Auditoria administrativa.
9. Relatórios e exportações.
10. Design e experiência.
11. Definições da plataforma.
12. Testes e deployment.

## Estado das migrations

- Migrations 008–019 confirmadas pelo utilizador como aplicadas no remoto em 2026-12-05; não há migrations pendentes e não devem ser reaplicadas.
- Uma consulta anterior encontrou apenas 001–007 no ledger; reconciliar esse histórico separadamente, sem inserir registos manualmente.
- A migration 020 continua apenas um rascunho adiado; não aplicar.

## Estado da Fase 1

- Implementado: rejeição de utilizadores sem perfil válido.
- Implementado em helpers: normalização de estados de veículo e deduplicação de viagens.
- Preparado em migration: organizações, IDs por organização, índices e policies RLS adicionais.
- Migrations 008/009 incluídas na confirmação de aplicação remota 008–019; atribuir organizações aos dados legados continua pendente.
- Pendente: integração real com Traccar/Supabase para confirmar telemetria e viagens.

## Estado da Fase 2

- Implementado no código: migrations de organizações, campos de veículos, grupos e histórico de atribuições.
- Implementado no backend: APIs de organizações, grupos e atribuição de veículos.
- Implementado no frontend: criação/listagem de organizações e grupos na área de utilizadores; cadastro de veículos pode selecionar organização/chassis/SIM.
- Migrations 008/009 incluídas na confirmação de aplicação remota 008–019.
- Pendente: atribuir explicitamente organização aos dados legados.
- Pendente: validar isolamento completo da árvore de organizações em ambiente real.

## Estado da Fase 3

- Implementado no código: permissões por role, preset, ajustes individuais e interseção com os planos de toda a hierarquia.
- Implementado no backend: guards de módulos, limites por árvore, herança de plano, auditoria e bloqueio de playback fora do intervalo autorizado.
- Implementado no frontend: editor de permissões/presets, limite de playback, menus e ações condicionados pelas permissões.
- Engine stop permanece protegido por autorização e validação de segurança do veículo.
- Migrations 010–012 incluídas na confirmação de aplicação remota 008–019.
- Pendente: validar atribuições de plano/permissões e a hierarquia com dados reais.
- Implementado localmente: verificações de quota de Owner serializadas pela raiz da árvore e gravação do recurso na mesma transacção SQL; Developer mantém bypass.
- Implementado no código: quotas atómicas ligadas a organizações (`docs/drafts/020_atomic_organization_quotas.sql`). O utilizador reportou ter executado o SQL no Supabase em 2026-12-11, mas não sabe se já tinha sido aplicado. Verificar por leitura as RPCs e permissões remotas antes de qualquer nova execução; a migration ainda não faz parte da sequência numerada nem do ledger reconciliado.

## Estado da Fase 4

- Implementado no backend: alteração de password, envio de recovery email, registo/revogação de sessões observadas e encerramento de SSE.
- Implementado no frontend: controles de alteração de password, recovery e encerramento de sessões no modal de utilizador.
- Implementado no acesso público: pedido de recuperação por email e página `/reset-password` para confirmar e actualizar a senha.
- Implementado: Owner limitado à sua organização e Developer protegido contra edição por Owner.
- Migration 011 incluída na confirmação de aplicação remota 008–019; validar revogação no Supabase real. Refresh tokens não são apagados fisicamente pelo Auth.
- Pendente: permitir a Redirect URL `/reset-password` na configuração do Supabase Auth e validar o fluxo com email real.

## Estado da Fase 5

- Implementada: visão geral reorganizada por operação, estado da frota, viagens, alertas e gestão/auditoria, com dados existentes e permissões efectivas.
- Implementado: `/dashboard` monta a mesma visão geral de `/`; a navegação principal mantém as secções internas.
- Implementada: identidade em grafite/cinza claro com vermelho AIConnect nos acentos e sidebar vinho escuro.
- Pendente: agregar distância, paragens e viagens de toda a frota; os endpoints actuais devolvem relatórios por dispositivo e o dashboard explicita o veículo em foco.
- Pendente: desenhar e aprovar um endpoint da API para consultar relatórios de viagens em lote, reduzindo o fan-out por veículo sem contornar os filtros de autorização.
- Pendente: validação visual em browser autenticado e confirmação com dados reais.

## Estado da Fase 6

- Implementado: ajuste automático do mapa à rota selecionada e marcador móvel do ponto temporal ativo.
- Implementado: controlos de reprodução, pausa, reposicionamento, velocidade e indicação da hora do ponto.
- Implementado: normalização/ordenação de pontos de rota e descarte de coordenadas ou timestamps inválidos.
- Pendente: validação visual em browser autenticado e confirmação com posições reais do Traccar.

## Estado da Fase 7

- Implementada: ficha detalhada acessível na listagem de veículos, com identificação, dados de rastreamento e última posição GPS.
- Implementado: campos IMEI, chassis e SIM condicionados pelas permissões sensíveis existentes.
- Implementado: indicação explícita de posições antigas/indisponíveis e atalho para localizar o veículo no mapa.
- Pendente: validação visual em browser autenticado e conferência com telemetria real.

## Estado da Fase 8

- Implementado: auditoria exibe responsável, ações traduzidas, detalhes redigidos e filtros locais por texto, entidade e período.
- Implementado localmente no branch `audit-scope`: Developer consulta globalmente; Owner vê as próprias ações e a árvore organizacional; Manager/Dispatcher com `audit.view` veem ações próprias e entradas associadas aos veículos atribuídos; Viewer não tem acesso.
- Implementado: novas entradas recebem a organização do responsável; criação de utilizador agora também é auditada.
- Implementado: valores sensíveis não são devolvidos nos detalhes e updates de veículos registam apenas os campos alterados.
- Pendente: validação visual autenticada e confirmação dos escopos com utilizadores de organizações reais.

## Estado da Fase 9

- Implementado: exportação CSV do resumo e viagens do veículo/período seleccionado, com paragens da viagem aberta; requer `trips.export`.
- Implementado: relatório imprimível com resumo, viagens e paragens da viagem aberta; requer `reports.export` e pode ser guardado como PDF pelo navegador.
- Implementado sem novas rotas, tabelas ou dependências; IMEI, chassis e telefone do SIM não entram nos ficheiros.
- Pendente: validação visual autenticada, conferência com relatórios reais do Traccar e revisão da paginação PDF em navegadores suportados.

## Estado da Fase 10

- Implementado: login com logo AiConnect em fundo fullscreen desfocado, overlay escuro, card central glassmorphism, campos/botão arredondados e responsividade.
- Implementado: mostrar/ocultar senha, recuperação pública integrada com a Fase 4, validação de senha e estados de loading/feedback.
- Implementado: glassmorphism subtil em topbar, notificações e painéis da visão geral; sidebar vinho escuro e superfícies claras de mapa/tabelas preservadas.
- Implementado: indicador de foco por teclado consistente nos controlos interactivos e redução de animações quando o sistema pede movimento reduzido.
- Implementado: menu lateral mobile fechado deixa de aceitar foco; ao abrir, recebe foco inicial, fecha com Escape e devolve foco ao botão de abertura.
- Pendente: validação visual do login em ecrãs móveis/tablets, do dashboard autenticado e teste manual com teclado/leitor de ecrã.

## Estado da Fase 11

- Implementada: secção de definições apenas de leitura, visível exclusivamente para Developer.
- Implementado: consulta `/health` e configuração booleana dos canais existentes usando endpoints já disponíveis; não expõe segredos nem permite alterações.
- Explicitamente não verificado: entrega de webhooks, conectividade Traccar e base de dados Supabase; o estado não é inferido a partir do health check.
- Pendente: validação visual com sessão Developer e confirmação dos estados num ambiente integrado.

## Estado da Fase 12

- Implementado: GitHub Actions executa testes e builds backend/frontend em Node.js 20 e 22, mais build da imagem da API.
- Implementado: Docker instala dependências via lockfile, mantém apenas dependências de produção no runtime e verifica `/health`.
- Implementado: pacote de deployment Vercel + VPS Docker/Caddy, templates de ambiente e checklist; API não publica porta directa e o PostgreSQL fica sem portas no host.
- Implementado: perfil opcional Traccar self-hosted com backup diário no disco do VPS, teste de restauro temporário e retenção aprovada de 14 dias.
- Validado localmente: 58 testes, builds backend/frontend, lockfiles em modo dry-run e configuração Compose nos perfis remoto/self-hosted.
- Pendente: execução do workflow no GitHub, pois ainda não foi enviado para o remoto.
- Pendente: build da imagem Docker local; o Docker Engine não estava activo neste ambiente.
- Pendente: configurar backups/PITR e testar restauro da base Supabase no projecto/plano; definir cópia off-site para os dumps locais.
- Pendente: configurar domínios, variáveis secretas e DNS no Vercel/VPS e só publicar após confirmação explícita do utilizador.

## Prioridade alta

1. Confirmar e documentar protocolo/tracker real.
2. Provisionar Supabase Auth e aplicar migrations 001-007.
3. Validar login, vehicle CRUD, SSE e REST contra ambiente real.
4. Validar engine stop/stop resume com um veículo estacionado e autorizado.
5. Confirmar RLS de `alerts` e adicionar policy restritiva se necessário.
6. Implementar deploy HTTPS/reverse proxy.

## Prioridade média

1. Adicionar testes end-to-end para frontend/backend.
2. Adicionar testes do servidor Express com mocks de Traccar/Supabase.
3. Tornar criações/edições veículo consistentes com compensation/rollback.
4. Mover rotas para routers/services modulares quando o volume aumentar.
5. Corrigir reconexão SSE no frontend.
6. Adicionar reset de senha e remoção de utilizador, se for requisito.
7. Implementar listagem/remoção de atribuição geofence de forma explícita.
8. Registrar `engineResume` em auditoria já é feito; alinhar validações operacionais.

## Técnico

1. Substituir cache em memória por Redis ou cache partilhado se houver múltiplas réplicas.
2. Reduzir funções monolíticas em `Dashboard.tsx`.
3. Introduzir testes E2E e CI.
4. Reduzir CORS Vercel global a domínios configurados.
5. Rever o modelo de organization/tenant antes de reutilizar `organization_id`.
6. Documentar backups e restore do Traccar/Supabase.
7. Configurar monitoring/healthchecks externos.
8. Verificar se o project Next precisa de headers CSP adicionais.

## Dependências

- O protocolo real bloqueia o teste físico e engine stop.
- Supabase real bloqueia validação de Auth/RLS.
- Traccar real bloqueia alertas, relatórios e geocercas.
- A decisão multi-tenant bloqueia uso futuro de `organization_id`.

## Futuro: remoção do papel Visualizador

Não implementar até definir o papel de destino dos utilizadores `viewer`, a migração de permissões e a comunicação aos clientes. A alteração requer uma migration compatível e validação dos perfis existentes; o papel permanece activo por enquanto.

## UX futura: rótulos dos papéis

- Alterar apenas os rótulos visíveis: `developer` → Programador, `owner` → Admin e `manager` → Gestor.
- Manter os valores internos dos papéis e a base de dados inalterados.
- Decidir numa etapa posterior se `dispatcher` continua visível como Operador ou se é fundido visualmente com Gestor/removido da interface; não remover o papel interno nesta alteração.
