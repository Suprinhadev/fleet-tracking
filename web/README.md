# Frontend: viagens e acessos

- Em Viagens, selecione até 50 veículos e aplique a seleção. Mais de um veículo usa o relatório em lote; falhas individuais produzem totais parciais assinalados. O tempo parado é obtido por veículo e fica indisponível quando não é possível calcular o conjunto completo. CSV e PDF permanecem disponíveis para relatórios de um veículo.
- Admin e Programador com `users.manage` podem editar os presets dos papéis. O Programador deve escolher a organização. Utilizadores sem permissões individuais herdam o preset; a API não fornece a origem das permissões individuais, pelo que a interface não a identifica.
- O Programador pode criar um Admin sem selecionar organização, escolhendo um plano ativo. A organização é criada com o nome do Admin e os veículos são atribuídos depois.
- O Programador pode suspender ou reativar organizações. A API publicada não disponibiliza a eliminação nem a verificação completa de vínculos para esta operação.
- Na criação de Gestor, Operador ou Visualizador, as permissões podem ser personalizadas após carregar o preset. A API cria primeiro a conta ativa com o preset e depois recebe as permissões individuais; uma falha parcial exige verificar e corrigir a conta antes de entregar a senha. O limite de reprodução e as permissões sensíveis são preservados a partir da resposta da API.
