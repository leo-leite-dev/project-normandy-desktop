# Normandy Desktop — migração offline para OpenCode 2.2.5

## Estado

O runtime do aplicativo usa OpenCode 2.2.5 nos modos Projeto e Conversa livre. A migração dos dados reais de origem ainda **não foi executada**. O procedimento preserva as origens e nunca reutiliza automaticamente perfis v2 preexistentes; perfis incompletos ou divergentes bloqueiam a ativação.

A validação anterior da janela Tauri/WebView2 usou perfis temporários, confirmou alternância dos modos, health v2.2.5 e catálogo local sem prompts. Capturas de revisão são artefatos locais ignorados pelo Git. Isso validou a integração no sandbox, não a migração dos dados reais.

## Bloqueio atual

Uma validação anterior encontrou `ENOENT` para um objeto do armazenamento snapshot e inventários de metadados divergentes enquanto havia servidores OpenCode ativos. Não foi possível determinar se o objeto era órfão ou necessário a uma sessão; o procedimento exige que o operador informe o caminho relativo do objeto reportado e não ignora ausências.

O procedimento não lê nem imprime conteúdo de bancos ou credenciais nas mensagens de status e não apaga, renomeia ou modifica as origens v1. Nenhum processo externo é encerrado pelo migrador.

## Validação em cópia isolada para Desktop 2

Este procedimento não instala Desktop 2 nem ativa perfis em `%LOCALAPPDATA%\com.normandy.desktop2`. Ele copia as origens para `%LOCALAPPDATA%\Temp\opencode\normandy-desktop2-migration-*`, confere a cópia por SHA-256, executa o migrador oficial apenas nessa cópia e compara o inventário completo de IDs e diretórios das sessões v1/v2 de Projeto e Conversa livre. O limite é 100.000 sessões por perfil; paginação/truncamento, IDs ausentes/duplicados ou diretórios diferentes bloqueiam a validação.

1. Feche **normalmente** a Normandy instalada, a Tauri DEV, todas as janelas/TUIs OpenCode e servidores iniciados manualmente. Não use `Stop-Process` nem force o encerramento.
2. Em PowerShell, confirme que não há processos envolvidos:

   ```powershell
   Get-CimInstance Win32_Process |
     Where-Object { $_.Name -in @('normandy-desktop.exe', 'opencode.exe') } |
     Select-Object Name, ProcessId, ExecutablePath
   ```

   Se houver saída, feche esses aplicativos normalmente e repita o comando. O script também faz essa checagem antes e depois da cópia e aborta se encontrar algum processo.

3. Confirme o plano somente leitura e o runtime legado exato:

   ```powershell
   npm.cmd run migrate:opencode-v2
   $env:NORMANDY_OPENCODE_V1_EXECUTABLE = Join-Path $env:APPDATA 'npm\node_modules\opencode-ai\bin\opencode.exe'
   & $env:NORMANDY_OPENCODE_V1_EXECUTABLE --version
   ```

   A versão esperada é `1.19.4`. Não prossiga se o plano falhar, mostrar origens diferentes das esperadas ou a versão não corresponder.

4. Confira o objeto que causou o `ENOENT`. Substitua o placeholder pelo caminho relativo informado pelo diagnóstico local; não use caminho absoluto:

   ```powershell
    $objectRelativePath = 'snapshot/<snapshot-id>/<session-id>/objects/<prefix>/<object-id>'
    $object = Join-Path (Join-Path $env:USERPROFILE '.local\share\opencode') $objectRelativePath
   Test-Path -LiteralPath $object
   ```

5. Execute a validação isolada com o caminho relativo obrigatório:

   ```powershell
   npm.cmd run validate:migration-copy -- --execute-isolated-copy `
      --require-snapshot-object "$objectRelativePath" `
     --v1-executable "$env:NORMANDY_OPENCODE_V1_EXECUTABLE"
   ```

   O processo gera primeiro cópias verificadas; depois, o OpenCode v1.19.4 lista sessões incluindo arquivadas pela rota oficial `/experimental/session`, e o v2.2.5 lista sessões pela API `/api/session`. Os conjuntos de IDs e os diretórios são comparados. O objeto obrigatório é conferido por SHA-256 na origem e na cópia **após** o inventário v1, para que uma ausência não esconda a lista de sessões da cópia.

   Se o objeto continuar ausente, o migrador **não inicia a conversão v2**: deixa a cópia sandbox e os inventários v1 em staging para diagnóstico. Isso não classifica o objeto como órfão. Se a comparação de sessões falhar, os inventários v1/v2 também são preservados em arquivos privados no staging. Em ambos os casos, mantenha o caminho de staging e revise antes de removê-lo. Em sucesso, o script grava apenas um relatório resumido em `%LOCALAPPDATA%\Temp\opencode` e remove a cópia sandbox.

Este comando valida somente cópias temporárias. Uma migração real continua exigindo autorização separada; não execute `--execute` do migrador real como parte deste procedimento.

## Origens e preservação

Origens locais padrão:

- Projeto — `%USERPROFILE%\.config\opencode` e `%USERPROFILE%\.local\share\opencode`.
- Conversa livre — `%LOCALAPPDATA%\com.normandy.desktop\opencode-personal\data\opencode`.
- Personalidade — `%APPDATA%\com.normandy.desktop\PERSONALITY.md`.
- Memória do Espelho — `%LOCALAPPDATA%\com.normandy.desktop\personal\mirror` (permanece no local atual e não é copiada/alterada pelo migrador).

O migrador copia os diretórios de configuração/dados para staging, não lê nem imprime valores de credenciais, verifica cada arquivo por SHA-256 e deixa as origens intactas. O arquivo de configuração JSONC de Projeto é preservado e selecionado explicitamente pelo runtime v2. Para Desktop 2, o workspace pessoal é copiado ao armazenamento de destino, mas as sessões v1 podem manter o caminho absoluto antigo. O comparador exige que o caminho retornado pelo v2 corresponda ao workspace Desktop 2; se não corresponder, a ativação é bloqueada. Nenhum banco é editado diretamente para reescrever caminhos.

Os perfis v2 existentes em `%LOCALAPPDATA%\com.normandy.desktop\opencode-v2.2.5\project` e `personal` não são mesclados nem reutilizados. Após validação do staging, são arquivados sob um novo diretório `opencode-v2.2.5.recovery-<UTC>` antes da ativação dos perfis recém-migrados. Os dados e credenciais originais v1 não são removidos.

## Migração real (aguarda autorização)

A etapa de ativação nos diretórios reais não faz parte da validação isolada acima. **Não execute `--execute` nem migre os perfis reais sem autorização explícita.** Quando autorizada, deve usar os IDs de origem `com.normandy.desktop` e destino `com.normandy.desktop2`, a origem v1.19.4 exata, o objeto snapshot obrigatório, o comparador integral de sessões e o backup/rollback. O migrador interrompe antes da ativação se qualquer arquivo, ID, diretório de sessão, configuração pessoal ou hash divergir. A validação não chama inferência nem geração.

### Rollback

Feche a Normandy e os processos v2. Preserve os perfis ativados, renomeando-os para um novo diretório de recuperação em vez de sobrescrevê-los; restaure `project` e `personal` do recovery produzido pelo migrador. A versão v1 e os diretórios-fonte permanecem disponíveis e inalterados. Sessões criadas somente após ativar v2 não são automaticamente sincronizadas para a v1.

## Validação do utilitário

Fixtures sintéticas verificam cópia byte a byte, recusa de mesclagem sobre destino não vazio e configuração pessoal com negação por padrão. Não usam credenciais reais, perfis do usuário, inferência ou geração.

## Critérios para declarar conclusão

- O migrador termina com sucesso e grava o relatório/recovery.
- A Normandy real, após ativação, conecta a duas instâncias v2 distintas, carrega sessões/catálogos e mostra a configuração pessoal segura.
- A origem v1 e as credenciais continuam intactas e a rota de rollback está disponível.

Até que os critérios sejam cumpridos, a migração definitiva não está concluída.
