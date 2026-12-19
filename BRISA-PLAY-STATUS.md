# Brisa Play · 1.0.18 · Test

## Português

Em **Complementos → Instalados**, o Brisa verifica os manifestos dos complementos ativos quando você abre o painel. O ponto verde indica um manifesto acessível e compatível. Vermelho indica falha neste dispositivo. Cinza indica uma fonte desativada ou ainda sem resultado. A hora é local. Use **Testar** para uma fonte ou **Verificar todos** para ignorar o resultado anterior. Para IPTV, use o teste individual.

Um manifesto pode responder mesmo se o catálogo estiver vazio, se for preciso configurar o acesso ou se o vídeo não estiver disponível. A reprodução continua durante o teste. Erros de rede podem incluir DNS, bloqueio pelo navegador e falhas do servidor. Não publique URLs personalizadas em capturas de tela.

## English

Open **Complementos → Instalados** to check enabled add-on manifests. Green means a compatible manifest was reachable from this device. Red indicates a failed check. Gray means disabled or unchecked. **Testar** checks one source. **Verificar todos** refreshes all enabled add-ons. IPTV checks are manual. A valid manifest does not guarantee catalog or video availability. Keep private URLs out of screenshots.

## Español

Abre **Complementos → Instalados** para comprobar los manifiestos de los complementos activos. El verde indica que se pudo leer un manifiesto compatible desde este equipo. El rojo indica un fallo y el gris una fuente desactivada o pendiente de comprobar. **Testar** comprueba una fuente y **Verificar todos** repite todas las comprobaciones de complementos activos. Las listas IPTV se comprueban manualmente. Un manifiesto válido no garantiza que el catálogo o el vídeo estén disponibles. Evita compartir direcciones privadas.

## Development

The hub in src/player.js keeps results in memory for five minutes. It starts at most three concurrent manifest checks per batch, each with a ten-second timeout. Closing the hub cancels the batch. The existing transport omits cookies, rejects redirects for add-ons and limits JSON responses to 4 MiB. The status shows the local check time. Opening a video is a separate action.

Run node verify-addon-status.cjs from the repository root with playwright-core available and CHROME_PATH set to the Chrome executable if needed. The test intercepts network traffic and exercises HTTP 503 recovery, disabled sources, catalog navigation, ratings, trailer links, URL masking and narrow layouts. Physical TV synchronization needs a separate device test.
