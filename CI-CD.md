# CI/CD do Brisa — estudo de caso

## O problema real da versão 1.0.27

O executável, o instalador e o Cargo usavam versões que podiam divergir. Um build bem-sucedido chegava a produzir o arquivo 1.0.26 quando a etapa seguinte esperava 1.0.27. Além disso, Windows e macOS tinham filtros de disparo diferentes, e a publicação procurava dois runs independentes por IDs fixos. A publicação também tentava ler o Cargo.toml sem fazer checkout.

## Fluxo proposto no repositório

```mermaid
flowchart TD
    A["Push em main / pull request / execução manual"] --> B["CI: versão e testes das validações"]
    B --> C["Windows: build, instalador x64 e testes"]
    B --> D["macOS: build universal, assinatura ad hoc e smoke test"]
    C --> E["Gate: dois jobs verdes no mesmo run"]
    D --> E
    E --> F{"Main?"}
    F -->|Não| G["Fim: CI, sem publicar"]
    F -->|Sim| H["Validar versão, nomes e SHA-256"]
    H --> I["Rascunho da release: conferir assets"]
    I --> J["Publicar versão nova"]
    classDef check fill:#dbeafe,stroke:#2563eb,color:#172554
    classDef build fill:#fef3c7,stroke:#d97706,color:#451a03
    classDef release fill:#dcfce7,stroke:#16a34a,color:#14532d
    class B,E,H check
    class C,D build
    class I,J release
```

- **CI (Continuous Integration):** valida cada push em main, PR para main e execução manual.
- **CD (Continuous Delivery/Deployment):** apenas main pode publicar. A publicação depende dos dois builds do mesmo commit, dos testes e da conferência dos arquivos.
- **Fonte única da versão:** altere a versão do pacote em Cargo.toml e regenere Cargo.lock com Cargo. Os metadados do instalador Windows e do aplicativo macOS são derivados dessa versão.
- **Artefatos:** arquivos intermediários entregues pelos jobs de build ao job de publicação. Os aliases sem versão servem aos links de download existentes.
- **Gate de qualidade:** o job de publicação falha se faltar algum arquivo, se o SHA-256 estiver incorreto ou se as versões não coincidirem.
- **Privilégio mínimo:** tarefas de validação e build têm acesso de leitura; só a publicação em main tem acesso de escrita.
- **Concorrência:** uma publicação ativa não é cancelada; antes de publicar, confirma-se que main não avançou durante o build.
- **Release imutável:** uma versão publicada não tem seus arquivos substituídos automaticamente. Uma atualização precisa de nova versão.

## Como publicar

1. Abra uma PR normalmente usando Conventional Commits no título/commits: `fix:` ou `perf:` gera patch; `feat:` gera minor; `!` ou `BREAKING CHANGE:` gera major.
2. Após o merge em `main`, **Versionamento automático** analisa os commits desde a última tag semver publicada. Commits de documentação, CI e manutenção sem impacto de produto não geram uma release.
3. Quando há mudança de produto, o workflow atualiza `Cargo.toml` e a entrada raiz de `Cargo.lock` com `scripts/bump_version.py`, cria um commit `chore(release)` e dispara o workflow **CI/CD Brisa** explicitamente. O commit de versão não inicia outro ciclo de versionamento.
4. **CI/CD Brisa** compila e testa Windows/macOS no mesmo run. Só publica depois de validar nomes, versões, aliases e SHA-256 dos artefatos.
5. Releases e tags existentes permanecem imutáveis. Em caso de falha, corrija a causa e reexecute o workflow de publicação; não substitua assets de uma versão publicada.

O incremento manual continua disponível para casos excepcionais: `python scripts/bump_version.py patch|minor|major`. Não execute junto com o versionamento automático para o mesmo conjunto de commits.

## Rollback e limites

- Antes da publicação, a release anterior continua disponível para atualização/download.
- Após publicar, se houver regressão, reverta a mudança de código com git revert e publique uma versão de correção **superior**; clientes que já atualizaram podem não aceitar downgrade automático.
- SHA-256 verifica integridade, não substitui assinatura de código. O pipeline preserva as verificações de assinatura dos componentes Microsoft e a opção de assinar Brisa com certificado; o macOS usa assinatura ad hoc, não notarização.
- Os testes automatizados não demonstram por si só funcionamento em todos os dispositivos ou em todas as versões do sistema operacional. Teste também instalação, atualização e funcionalidades reais em Windows e macOS.

## Exercício para nossos estudos

Por que usar needs em vez de dois workflows independentes? O que aconteceria se apenas um dos builds passasse? Qual é a diferença entre CI, entrega contínua e implantação contínua? Por que corrigir com uma nova versão é mais seguro do que substituir os binários de uma release já distribuída?
