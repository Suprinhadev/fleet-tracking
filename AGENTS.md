# AGENTS.md

Este documento define instruções permanentes para agentes de IA que alterem este repositório.

## Antes de começar

1. Ler `docs/PROJECT_OVERVIEW.md`.
2. Consultar `docs/ARCHITECTURE.md` antes de alterar comunicação entre módulos.
3. Consultar `docs/BUSINESS_LOGIC.md` antes de alterar comportamento.
4. Consultar `docs/API_REFERENCE.md` para endpoints existentes.
5. Consultar `docs/DATABASE.md` antes de alterar dados/Supabase.
6. Verificar `docs/KNOWN_ISSUES.md` para riscos conhecidos.

## Regras obrigatórias

- Preservar o código funcional não relacionado com a tarefa.
- Nunca incluir trailers `Co-Authored-By:` em mensagens de commit nem descrições de PR.
- Não recriar funcionalidades que já existem.
- Não substituir tecnologias sem autorização explícita.
- Não inventar APIs, tabelas, campos, roles ou funcionalidades.
- Não apagar código sem compreender dependências.
- Não introduzir breaking changes sem avaliar frontend, backend e dados.
- Manter compatibilidade com Next.js, Express, Traccar e Supabase.
- Nunca colocar secrets ou credenciais reais em código ou documentação.
- Não alterar migrations já aplicadas sem um plano de compatibilidade.
- Não modificar dados do Traccar/Supabase sem autorização da tarefa.

## Segurança

- `TRACCAR_PASSWORD` e `SUPABASE_SERVICE_ROLE_KEY` são server-only.
- Toda API sensível deve continuar a validar bearer token e role.
- Filtros por dispositivo não podem ser removidos ou contornados.
- Comandos de motor devem manter validação server-side.
- Não reduz CORS ou RLS sem justificar impacto.

## Fluxo incremental

1. Compreender a tarefa e o resultado esperado.
2. Consultar documentação relevante.
3. Inspeccionar ficheiros envolvidos e dependências.
4. Identificar impacto em frontend, API, Traccar e Supabase.
5. Apresentar ou estabelecer um plano limitado.
6. Implementar apenas a alteração necessária.
7. Executar testes/builds menores relevantes.
8. Rever o diff e efeitos laterais.
9. Atualizar documentação se o código ou comportamento mudar.

## Validação

- Backend: `npm test` e `npm run build`.
- Frontend: `cd web && npm run build`.
- Docker: `docker compose config` quando alterar Compose.
- Informar claramente testes executados e testes não executados.
- Não afirmar que integração externa funciona sem validar com ambiente real.

## Documentação

- Quando documentação estiver desatualizada, confirmar no código antes de confiar nela.
- Atualizar `docs/` e esta instrução quando houver mudança arquitectural.
- Distinguir factos confirmados, implementados, testados e não validados.
