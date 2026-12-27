# CI/CD do Brisa — estudo de caso

## Princípios

- Um workflow de release é o orquestrador único: detecta mudanças, prepara a versão, compila as duas plataformas, valida artefatos e publica.
- O CI de pull request é separado e somente leitura. Ele valida o merge resultante e executa builds de Windows e macOS, mas nunca publica.
- Os workflows de plataforma são componentes reutilizáveis (workflow_call), não processos de release independentes.
- A versão é preparada uma única vez antes dos builds. Ambos compilam exatamente o mesmo SHA, com a mesma versão.
- O commit automático da versão é produzido dentro da execução atual; não depende de um segundo evento push nem de outro workflow.

## Fluxo

```mermaid
flowchart TD
    A["Pull request"] --> B["CI: validação + builds Windows/macOS"]
    C["Merge em main"] --> D["Release: detectar Conventional Commits"]
    D --> E["Incrementar Cargo.toml e Cargo.lock"]
    E --> F["Fixar SHA da versão preparada"]
    F --> G["Build Windows"]
    F --> H["Build macOS"]
    G --> I["Validar artefatos e SHA-256"]
    H --> I
    I --> J["Publicar release imutável"]
```

## Política de versionamento

- feat: gera minor.
- fix, perf, refactor e revert: geram patch.
- ! no cabeçalho ou BREAKING CHANGE: no corpo gera major.
- Se houver vários tipos no intervalo, prevalece major, depois minor e patch.
- docs, ci, test, chore e outros commits sem impacto de produto não geram release.
- O título da PR/commit de merge precisa seguir Conventional Commits para classificação automática.
- Se a versão já tiver sido incrementada, mas o build/publicação falhar, a próxima execução retoma a versão pendente em vez de incrementá-la novamente.

## Execução e segurança

- O CI de PR tem contents: read; código de PR não recebe permissão de escrita.
- Apenas o job de preparação pode atualizar a versão em main; somente o job final pode publicar.
- Windows e macOS executam em paralelo, recebendo o mesmo SHA exato.
- A publicação exige os dois artefatos do mesmo run, nomes/versões corretos, aliases idênticos e SHA-256 válidos.
- Antes de publicar, o workflow confirma que main ainda aponta para o SHA compilado.
- Releases publicadas e seus assets são imutáveis. Uma correção exige uma nova versão.
- Para retomar manualmente uma release pendente, execute workflow_dispatch em main; ele reutiliza a versão presente em Cargo.toml/Cargo.lock.

## Histórico da versão 1.0.27

A divergência entre Cargo.toml/Cargo.lock, recursos Windows e Inno Setup fez com que o pipeline tentasse gerar instaladores com versões diferentes. Também houve uma corrupção de sintaxe em package.ps1. As correções incluíram uma fonte única de versão, validação PowerShell antes dos builds, testes de release, conferência de artefatos e SHA-256. A validação precisa falhar de forma explícita; não deve ser removida para fazer um build passar.
