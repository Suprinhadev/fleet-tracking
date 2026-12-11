# Frontend

## Stack

- Next.js 16.4.6
- React 19
- TypeScript
- Leaflet/React-Leaflet
- Lucide React
- Supabase JS
- CSS global em `web/app/globals.css`

## Estrutura

- `web/app/layout.tsx`: layout raiz e metadata.
- `web/app/page.tsx`: monta `Dashboard` na rota `/`.
- `web/app/dashboard/page.tsx`: alias directo da mesma visão geral em `/dashboard`.
- `web/app/reset-password/page.tsx`: conclusão pública do fluxo de recuperação de senha.
- `web/components/Dashboard.tsx`: aplicação principal.
- `web/components/TrackerMap.tsx`: mapa Leaflet.
- `web/lib/supabase.ts`: cliente Supabase browser.
- `web/lib/position-state.ts`: estado de posição e merge.
- `web/lib/engine-stop.ts`: regra de bloqueio de interface.
- `web/lib/geofences.ts`: WKT de geocercas.
- `web/lib/trips.ts`: normalização e resumo de viagens.
- `web/lib/units.ts`: conversão knots/km/h.

## Navegação

A aplicação usa `/` e `/dashboard` como entradas para o mesmo `Dashboard`; a navegação entre módulos usa o estado local `activeSection`:

- `overview`
- `map`
- `vehicles`
- `trips`
- `alerts`
- `users`
- `geofences`
- `audit`
- `settings` (apenas Programador)

Não existem rotas Next.js separadas para cada módulo.

A ficha do veículo abre num drawer/modal a partir da lista ou do cartão rápido do mapa, sem navegar para uma página própria. Mantém os separadores de Resumo, Viagens, Alertas e Auditoria conforme as permissões efectivas e permite imprimir/guardar a ficha como PDF.

As definições da plataforma são apenas de leitura e exclusivas do Programador. Mostram os estados da API, da sessão autenticada, dos canais de email/WhatsApp e das verificações reais de Traccar/base de dados; não mostram valores secretos ou URLs e não afirmam que os envios de email/WhatsApp foram entregues.

## Sessão

`browserSupabase()` cria um único cliente com URL/anon key públicas. O dashboard consulta `getSession()` e utiliza o access token em todas as chamadas à API.

O logout executa `supabase.auth.signOut()`.

## Estado

Não há Redux/Zustand/Context global. `Dashboard.tsx` usa `useState`, `useEffect`, `useMemo` e `useRef`. A única sessão global relevante é a sessão do Supabase.

## Dados em tempo real

O dashboard:

- Atualiza `/api/devices` e `/api/positions` a cada 10 segundos.
- Apresenta a idade da última actualização com uma acção manual de actualização; o indicador não expõe detalhes técnicos da ligação.
- Mantém SSE `/api/live`.
- Se `/api/live` responder `429`, a interface não tenta reconectar automaticamente; o polling REST continua como fallback.
- Actualizações live de dispositivos são mescladas aos metadados já carregados, para eventos Traccar que não incluem campos Supabase (por exemplo, o limite de velocidade) não os apagarem do estado da interface.
- Recarrega a página quando recebe `accessChanged`.
- Faz logout quando recebe `accessRevoked`.
- Emite notificação do navegador para eventos live com permissão concedida.
- Esconde navegação e acções sem permissão efectiva e mostra mensagem quando a organização não tem plano activo ou está suspensa.

## Secções

### Visão geral

Organiza a frota em centro de comando, operação, distribuição/viagens, alertas, atenção e gestão/auditoria. Os indicadores operacionais, alertas, viagens e veículos offline respeitam o âmbito de veículos acessíveis; Dono/Programador com `groups.view` podem limitar a visão geral a um grupo. Os estados são calculados a partir de posições recentes e dos atributos Traccar. Os dados administrativos só são consultados para Dono/Programador com permissões efectivas.

Os indicadores ligados a destinos suportados usam URLs com `filtro`, `periodo` ou `tipo` de uma lista fixa. O destino mostra um chip removível com o filtro activo e mantém compatibilidade com o botão “voltar” do navegador. Links administrativos só aparecem com a permissão correspondente; URLs directas sem permissão não mostram dados.

A distância e as viagens do dia são agregadas usando os endpoints existentes de relatórios Traccar por dispositivo, em lotes pequenos e limitados aos veículos do âmbito actual. Se algum relatório falhar, a distância não é apresentada como um total parcial. Veículos sem posição aparecem como sem sinal; a duração offline é calculada a partir da última posição recebida e não é apresentada como duração de paragem. A página não apresenta módulos de combustível ou temperatura, nem inventa valores quando um relatório falha.

### Login

Usa o logo AiConnect como fundo fullscreen, com blur e overlay escuro; o formulário fica num card central translúcido com efeito glassmorphism. Campos e botão usam cantos arredondados e o vermelho da marca. O layout adapta-se a ecrãs móveis, tablets e desktops.

O login permite mostrar/ocultar a senha, evita submissões duplicadas e apresenta feedback de carregamento/erro. A recuperação envia o pedido por `browserSupabase().auth.resetPasswordForEmail`, sem expor o endpoint administrativo nem a chave service-role; o link regressa à origem actual em `/reset-password`, onde a nova senha é confirmada e actualizada. A senha exige pelo menos 12 caracteres. O endereço de redirecionamento deve estar permitido na configuração de Redirect URLs do Supabase Auth.

No dashboard, a sidebar usa fundo vinho/carvão, com texto branco e destaque vermelho na navegação activa. O logótipo transparente mantém as cores originais da marca, sem cartão branco. O restante fundo mantém-se claro; a transparência/blur fica limitada à topbar, notificações e painéis da visão geral, sem alterar a legibilidade das tabelas e do mapa.

### Mapa

Mostra o veículo seleccionado, marcador de curso/estado e geocercas no mapa. A ficha rápida do marcador é compacta; avisos de posição antiga e de telemetria em falta ficam na expansão do veículo, sem duplicação no popup.

O estado mostrado combina `fixTime`, velocidade, movimento, ignição e estado de ligação Traccar. “Em movimento” usa verde, “parado” azul escuro (`#1E3A8A`), “ocioso” âmbar e estados sem sinal fiável usam vermelho. Cartões, etiquetas e marcadores usam a mesma classificação. Uma posição com velocidade até 0.5 nós é “Parado” se a ignição estiver desligada ou não for enviada; ignição ligada resulta em “Ocioso”. Uma leitura GPS recente determina o movimento mesmo que a ligação Traccar esteja offline. Quando o Traccar indica o dispositivo online, uma posição estacionária continua classificada como “Parado” ou “Ocioso” mesmo que o `fixTime` tenha mais de 10 minutos; a interface indica que o estado se baseia na última leitura GPS. Sem posição, estado online resulta em “Estado desconhecido”, e sem ligação online em “Offline”. A ligação Traccar e a frescura da posição continuam a ser sinais distintos. A telemetria expande baterias, alimentação, ignição, sinal, satélites e movimento quando esses atributos existirem na posição Traccar.

Posições novas chegam por Traccar WebSocket/SSE e são também actualizadas por polling REST a cada 10 segundos. Uma posição atrasada é indicada pela idade do seu `fixTime`; o mapa não deve ser interpretado como um atraso zero quando o rastreador não envia reportes recentes.

Quando não há posição válida, usa coordenadas estáticas Maputo como posição de fallback visual. Isto não representa uma localização confirmada do veículo.

### Veículos

Pesquisa, filtro por estado, ficha detalhada em modal, edição/criação/apagamento e envio de comandos. A ficha reutiliza os dados de `/api/devices` e `/api/positions`, mostra a idade da posição GPS para não a apresentar como atual quando estiver desactualizada, apresenta “—” nos campos sem dados e condiciona IMEI, chassis e telefone do SIM às permissões sensíveis existentes. Não exige endpoints ou tabelas adicionais.

### Viagens

Suporta hoje, últimos sete dias, mês civil actual e intervalo personalizado. O período seleccionado (incluindo as datas personalizadas aplicadas) é preservado na sessão do browser após refresh; pesquisa e filtro por utilizador voltam ao estado neutro. Opções históricas e datas seleccionáveis seguem `playback.view` e o limite diário efectivo; para utilizadores com limite, o mês só é apresentado quando este cobre o período desde o primeiro dia do mês. Programador mantém o acesso histórico sem limite de plano, conforme a validação do backend. A página agrega relatórios apenas para os veículos devolvidos por `/api/devices`, em lotes de até quatro chamadas ao endpoint existente por dispositivo. Permite pesquisar por nome, matrícula, marca ou modelo; Programador e Dono com `users.manage` podem filtrar pelas associações actuais de veículos do utilizador, limitadas à sua hierarquia. Cada viagem e linha exportada identifica o veículo e a matrícula. Obtém pontos da rota e paragens em chamadas separadas para a viagem seleccionada. A rota é ajustada ao mapa e pode ser reproduzida com Play/Pause, controlo de posição, velocidade e marcador temporal; os pontos são ordenados por hora e os inválidos são descartados. Velocidade máxima zero no relatório Traccar é tratada como telemetria ausente, não como máximo real de zero.

Utilizadores com `trips.export` podem descarregar um CSV com o resumo e as viagens correspondentes ao período e filtros actuais, incluindo paragens da viagem seleccionada. `reports.export` permite imprimir o mesmo âmbito como PDF através do diálogo do navegador. Os ficheiros não incluem IMEI, chassis ou telefone do SIM; não foi criada uma API de exportação nem uma tabela adicional.

### Alertas

Tem as mini-abas “Ocorrências” e “Regras configuradas”. As ocorrências permitem reconhecer/resolver conforme papel. Em Regras configuradas, o formulário começa recolhido e abre ao clicar em “Criar alerta”; o selector lista apenas os tipos cuja configuração está implementada, actualmente excesso de velocidade. Developer/Owner com permissões de edição podem configurar limites inteiros de 1–300 km/h para veículo ou grupo; a regra do veículo prevalece sobre a do grupo, e sem regra explícita aplica-se o padrão Traccar. A lista apresenta as regras explícitas guardadas. Na edição do veículo, uma mini-secção mostra a regra do veículo ou do grupo, ou “Sem alertas configurados”, com atalho de gestão quando permitido.

### Utilizadores

As mini-abas separam utilizadores e organizações. A lista de utilizadores, atribuições e criação/edição só ficam disponíveis para Developer e Owner autorizado com `users.manage`; Manager não cria contas. Avatar, nome e botão “Overview” abrem o mesmo overview, que apresenta nome, email, contacto Auth, veículos visíveis e as cinco acções recentes executadas pela conta. Clicar num veículo navega para a secção Veículos e abre a ficha. A auditoria só é consultada com `audit.view`; o servidor mantém autenticação, escopo organizacional e filtro pelo actor. A edição abre um único modal com as abas Utilizador (perfil, estado, segurança e veículos atribuídos) e Permissões (preset, permissões individuais/sensíveis e limite de playback). Os controlos de password, recuperação e sessões são empilhados e dimensionados para ecrãs móveis. Dono só recebe utilizadores da sua organização; o backend continua a validar o acesso.

A criação de utilizadores tem mini-abas Utilizador e Permissões. Os únicos papéis seleccionáveis são Dono e Gestor; Dono recebe por defeito o preset de permissões Completo, Gestor Operacional. O preset Completo não aparece para Gestor. Estes presets são permissões de utilizador, separados dos planos comerciais que limitam a organização.

Os indicadores da aba não apresentam o papel do utilizador da sessão nem o número fixo de roles como um limite de contas. “Utilizadores ativos”, “Utilizadores bloqueados” e “Veículos atribuídos” reflectem os dados actualmente carregados.

Programador escolhe um plano ao criar uma organização e pode alterá-lo depois. Dono cria organizações-filhas sem escolher o plano; a filha herda automaticamente o plano da mãe.

Developer e Owner autorizado podem arquivar/restaurar organizações com confirmação. O arquivo mantém dados e filhas, mas suspende o acesso da árvore até restauro; organizações arquivadas deixam de estar disponíveis nos seletores de criação. Owner não pode arquivar a própria organização principal. As colunas da migration 016 existem no Supabase, mas o ledger consultado não mostrou a versão; não reaplicar a migration.

### Geocercas

Permite desenhar círculos/polígonos no mapa e atribuir vários veículos através de uma lista expansível com caixas de selecção e aplicação explícita. Círculos usam WKT `CIRCLE (lat,long,raio)`. Polígonos usam `POLYGON ((lat lon,...))`.

### Auditoria

Só aparece na navegação para `developer`/`owner`; identifica o responsável, traduz ações conhecidas, permite pesquisar, filtrar por entidade/data e paginar no servidor. Os detalhes são apresentados em texto legível; o JSON técnico só é expandido pelo Developer. Owner recebe apenas registos da sua árvore e as próprias entradas históricas sem organização associada.

## Loading, erros e feedback

Cada secção mantém estados próprios de loading. Erros são exibidos em banners/placeholders ou feedback toast. Os toasts ficam no canto inferior direito, incluem fecho manual, desaparecem após cinco segundos e fecham quando o utilizador interage com outra área. O resumo da viagem seleccionada fecha ao clicar fora; interagir com a viagem, controlos ou qualquer parte do mapa (incluindo arrastar para mover a vista) mantém-no aberto. A função `apiFailureMessage` tenta extrair `{error}` ou texto da resposta.

## Testes end-to-end

Os testes Playwright em `web/e2e/` cobrem login com sucesso/erro e navegação pelas secções não destrutivas em desktop e a 375 px. Supabase, API e tiles do mapa são simulados localmente; os testes bloqueiam métodos de escrita na API e não dependem de credenciais nem serviços externos. Executar com `npm run e2e` dentro de `web/`.

## Formulários

Os formulários usam `FormData` e validação nativa/servidor. Campos principais têm `required`, limites de comprimento e tipos HTML. As drawers de criação/edição só fecham após resposta de sucesso; erros mantêm o formulário aberto. A criação de utilizadores permite escolher preset, permissões e limite de reprodução. Zod no backend é a validação autoritativa.

## Design

CSS global com layout responsivo desktop/mobile, sidebar, topbar, cards e overlays. Não há design system externo. A UI está em português. Controlos interactivos recebem um indicador de foco por teclado consistente e animações respeitam `prefers-reduced-motion`.

Em ecrãs móveis, campos de texto, selecção e áreas de texto usam pelo menos 16px para evitar zoom automático ao focar no Safari do iOS. Checkboxes, opções, sliders e botões mantêm o tamanho próprio.

No mobile, a navegação lateral fechada fica fora do percurso de tabulação. Ao abrir, o foco vai para o botão de fechar; Escape fecha o menu e devolve o foco ao botão que o abriu.

`DashboardUI.tsx` reúne os componentes reutilizáveis de cabeçalho, KPI, estado vazio, tabela com scroll horizontal, drawer e confirmação. O cabeçalho, pesquisa, notificações e utilizador são comuns às secções. Em ecrãs móveis, os cartões ficam numa coluna, as tabelas mantêm scroll próprio e o menu lateral também pode ser aberto/fechado por gesto horizontal.

IMEI e identificadores internos do Traccar são apresentados apenas ao Programador. Os estados vazios incluem ícone, orientação e uma acção adequada quando disponível; erros de carregamento não são apresentados como listas vazias.
