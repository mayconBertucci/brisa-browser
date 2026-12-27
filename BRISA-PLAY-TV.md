# Brisa Play TV · Windows

## Português

1. Abra o Brisa Play e reproduza um MP4 compatível sob demanda. O botão de transmissão fica disponível depois que a imagem aparece.
2. Escolha **Brisa Play TV · Navegador com PIN**, marque **Assistir também neste computador** se desejar, e selecione a TV descoberta via DLNA. O modo direto continua disponível.
3. No navegador da mesma TV, abra o endereço local exibido no PC e digite os seis números em até três minutos. Mantenha o Brisa aberto. Pressione OK se o aparelho exigir uma interação para iniciar o vídeo.
4. Use as setas e OK. Com os controles ocultos, direita e esquerda deslocam a reprodução em 10 segundos. Segurar acelera se a TV repetir a tecla. A seleção de episódios depende dos dados da fonte.
5. Para estudar, ative a imagem no PC e use o botão de janela flutuante se o sistema o oferecer. Ajuste cada volume no próprio dispositivo. Para terminar, abra os controles de transmissão e escolha **Encerrar transmissão**.

O pareamento requer uma rede privada confiável e comunicação IPv4 entre TV e computador. O endereço pertence apenas à sessão. O HTTP local não é criptografado. Não compartilhe o PIN nem encaminhe portas. Se não abrir, confira o navegador, o isolamento da rede e a permissão de rede privada do Brisa. Em caso de codec incompatível, experimente MP4 H.264/AAC ou DLNA direto. O receptor não requer instalar aplicativo na TV.

## English

Start a compatible on-demand MP4 in the Windows app. Open Cast, select the browser receiver with PIN and optionally enable simultaneous desktop playback. Choose the DLNA-discovered TV, open the displayed address on that TV and enter the six digits within three minutes. Keep the desktop app running. Use arrows and OK, or press and hold left/right with the overlay hidden. End casting from the desktop. Use only a trusted private network. Local HTTP is unencrypted. Live streams, protected media and arbitrary codecs are outside this receiver's scope. Direct DLNA remains available.

## Español

Reproduce un MP4 compatible bajo demanda en Brisa para Windows. En el menú de transmisión, elige el navegador con PIN y, si quieres, activa la reproducción simultánea en el ordenador. Selecciona la TV detectada por DLNA, abre la dirección indicada en su navegador e introduce los seis dígitos en tres minutos. Mantén Brisa abierto. Utiliza las flechas y OK. Mantén pulsada una flecha horizontal con los controles ocultos para avanzar o retroceder más rápido. Finaliza la transmisión desde el ordenador. Utiliza una red privada de confianza. El HTTP local no está cifrado. Si el formato falla, prueba el modo DLNA directo.

## Maintenance

- The Windows bridge handles discovery, relay ownership and teardown in `src/player_transport.rs`. The receiver accepts only the selected TV's IPv4 address. The control credential is independent of the media URL. The desktop cannot pass a replacement media address through the state message.
- `src/tv_remote.rs` validates requests and exposes a narrow session state. The browser receiver in `src/tv_remote.html` reports position and handles input. The desktop follows the TV clock in `src/player.js`. Playback between devices is approximate and buffering can cause temporary drift.
- Run the Rust tests and `node verify-tv-reads.mjs`. For the two-page smoke test use `node verify-tv-receiver.cjs <sample.mp4>` with playwright-core and Chrome available. The fixture should allow seeking and last at least 40 seconds. This test substitutes the desktop transport with a local test server. Confirm actual device pairing, pause, seek, autoplay and disconnection separately.

## 1.0.20

- PT-BR — O receptor pareado troca progresso e comandos na mesma conexão lógica. A retomada usa o histórico do PC. Vídeos sem suporte a saltos ficam no PC.
- EN — The paired receiver exchanges progress and commands in one round trip. Resume uses PC history. Non-seekable playback stays on the PC.
- ES — El receptor vinculado intercambia el progreso y los comandos en una misma petición. La reanudación usa el historial del PC. Los vídeos sin acceso aleatorio se reproducen solo en el PC.
