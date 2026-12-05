# CI e testes E2E

O workflow `.github/workflows/ci.yml` corre em pull requests para `main` e em
pushes para `main`. Usa Node.js `22.14.0`, instala dependências com `npm ci`,
testa e compila a API, compila a web e executa os testes E2E Chromium. O job
tem limite de 30 minutos e só recebe a permissão GitHub `contents: read`.

Os testes E2E cobrem os ecrãs públicos de autenticação em `/` e `/dashboard`,
incluindo a abertura do formulário de recuperação de senha. Não submetem
credenciais nem contactam Supabase ou a API: o servidor de teste recebe as
variáveis públicas de integração vazias. O workflow não configura nem utiliza
segredos.

Para executar localmente, a partir da raiz:

```powershell
cd web
npm ci
npx playwright install chromium
npm run test:e2e
```

O relatório HTML é gerado em `web/playwright-report/` e os traces/imagens de
falhas em `web/test-results/`. O CI carrega esses ficheiros como artefacto
quando o job falha.
