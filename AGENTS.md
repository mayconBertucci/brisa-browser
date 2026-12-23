# Orientações para o Codex

- Use o agente principal por padrão. Se precisar delegar, use um especialista por vez e reaproveite o mesmo agente nas etapas relacionadas. Só paralelize frentes independentes com ganho concreto de tempo que justifique o contexto adicional.
- O agente principal coordena a execução. Use o papel `orchestrator` para um planejamento independente quando ele justificar uma chamada adicional. Mantenha a delegação no agente principal.
- Atribua cada arquivo a um único responsável por vez. Quando houver dependência, combine o contrato e trabalhe em sequência. Compartilhe a tarefa, os arquivos ou símbolos relevantes e os critérios de aceitação.
- Peça resultados curtos com arquivos, decisão, verificações e bloqueios. Reuse os achados existentes e evite explorações duplicadas.
- Use `low` como padrão. Reserve os papéis de implementação com `medium` para trabalho complexo e os de arquitetura e revisão com `high` para decisões, investigações e riscos difíceis.

## Consulta econômica do projeto

- Comece pelo diff e pelos símbolos envolvidos. Consulte `python .codex/mapa.py inspector` substituindo inspector pelo módulo desejado. Sem argumento, o script gera o grafo DOT. As referências são aproximadas. Confirme as definições e chamadas nos módulos indicados. Leia só os trechos necessários para verificar o fluxo.
- Passe aos agentes os caminhos, símbolos, resultados já confirmados e uma pergunta específica. Centralize compilações e testes integrados no agente principal para evitar concorrência pelo mesmo executável.

## Compilação de teste do Brisa

- Ao entregar uma compilação de teste para Windows, copie o executável e seus arquivos de execução para uma subpasta de `../teste-atual/` e atualize `../teste-atual/compilacao.txt` com o caminho relativo do novo executável. O atalho `Abrir Brisa de teste.cmd` é o ponto de entrada do usuário.
- Reuse o perfil de teste configurado no atalho. Mantenha o perfil, as listas importadas e os artefatos de teste fora da publicação.
