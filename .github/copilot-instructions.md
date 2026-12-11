# GitHub Copilot instructions

- Consulte `AGENTS.md` antes de alterações significativas.
- Leia a documentação detalhada em `docs/` conforme a tarefa:
  - arquitetura: `docs/ARCHITECTURE.md`;
  - API: `docs/API_REFERENCE.md`;
  - base de dados: `docs/DATABASE.md`;
  - frontend: `docs/FRONTEND.md`;
  - backend: `docs/BACKEND.md`;
  - regras: `docs/BUSINESS_LOGIC.md`;
  - ambiente: `docs/ENVIRONMENT_SETUP.md`;
  - riscos: `docs/KNOWN_ISSUES.md`.
- Preserve tecnologias existentes: Next.js/React no frontend, Express/TypeScript no backend, Traccar e Supabase.
- Não recrie funcionalidades existentes, invente endpoints/tabelas/campos ou introduza breaking changes.
- Preserve autenticação bearer, roles e filtros por dispositivo.
- Nunca exponha `TRACCAR_PASSWORD` ou `SUPABASE_SERVICE_ROLE_KEY` no frontend ou em documentação.
- Faça alterações incrementais e limitada à tarefa.
- Nunca inclua trailers `Co-Authored-By:` em mensagens de commit, descrições de PR ou outros textos de PR.
- Valide com `npm test`, `npm run build` e, para o frontend, `cd web && npm run build`.
- Atualize documentação quando mudar arquitectura ou comportamento.
