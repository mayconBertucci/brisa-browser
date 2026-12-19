# Brisa Play · Cinema · 1.0.18

## Português

Início mostra uma seleção de 16 fichas com dados editoriais e identificadores do IMDb. A nota é a obtida do Cinemeta na preparação do catálogo. As imagens vêm de images.metahub.space e o endereço IP da conexão é visível ao servidor das imagens. A disponibilidade das capas depende da rede. Os trailers abrem no YouTube. Os vídeos de demonstração e canais de acesso livre aparecem em fileiras próprias.

Use Explorar para acessar Minhas listas, os sites oficiais e os filtros de busca. Use o menu de três pontos para importar arquivos ou colar links. O botão TV amplia a navegação com setas e abre os controles de transmissão durante uma reprodução compatível. Minha lista guarda favoritos neste perfil. Para reencontrar favoritos de complementos, carregue o catálogo correspondente.

A ficha editorial permite consultar sinopse e sugestões sem interromper o vídeo em andamento. Assistir ou Ver episódios abre o reprodutor e consulta as fontes instaladas. Metadados não comprovam que haja uma fonte disponível.

## English

Home displays 16 curated titles with IMDb IDs and snapshot ratings from Cinemeta. Artwork loads from images.metahub.space, which receives the connection IP address. Trailer links open YouTube. Explore includes imported lists, official sites and search. Use the overflow menu to open files and links. TV mode supports arrow navigation and opens casting controls during compatible playback. Favorites are local and resolve against loaded catalogs. Viewing an editorial title sheet leaves playback intact. Selecting playback or episodes queries configured sources.

## Español

Inicio muestra una selección de 16 títulos con identificadores de IMDb y puntuaciones de Cinemeta obtenidas al preparar el catálogo. Las imágenes se cargan desde images.metahub.space, que recibe la dirección IP de la conexión. Los tráileres se abren en YouTube. Explorar incluye listas importadas, sitios oficiales y búsqueda. El menú de tres puntos permite abrir enlaces y archivos. El modo TV admite navegación con flechas y abre los controles de transmisión durante la reproducción compatible. Los favoritos se guardan en el perfil local y dependen de los catálogos cargados. Abrir la ficha editorial conserva la reproducción en curso. Al reproducir o consultar episodios se buscan fuentes configuradas.

## Architecture notes for a future walkthrough

- Rust embeds the player resources in the Windows build. The internal page uses the existing restricted browser origin.
- player-catalog.json stores editorial records separately from playable entries. A record with kind editorial carries an IMDb identifier, metadata and art, with no playable URL.
- player.js converts records in editorialEntry, routes views with navigateLibrary and collectionForPage, renders rails in displayHome and opens the independent sheet with openInfo.
- openAddonEntry resolves metadata and episodes. resolveEpisodeSources uses the enabled stream providers. Public catalog metadata is separate from media availability.
- The current profile stores favorites as lookup keys. The saved title key is not an identity or authorization mechanism. History for series uses title and episode identifiers to resolve sources again.
- party.js handles the existing room, chat and profile interfaces. Cross-device favorites, Google sign-in and a persistent friend graph are separate pending work.
- verify-addon-status.cjs tests the catalog, narrow screens, favorites and manifest failures with isolated responses. A physical TV test remains necessary.
