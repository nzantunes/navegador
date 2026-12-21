// Papaléguas Universal Auto-i18n — Detecta o idioma do aparelho (navigator.language)
// e traduz automaticamente toda a interface para EN, ES, DE, FR e IT (PT-BR é nativo = 0ms).
// Dica de teste em qualquer navegador: adicione ?ui_lang=en (ou es, de, fr, it, pt) na URL.
(function () {
  'use strict';

  function detectInitialLang() {
    try {
      const qs = new URLSearchParams(window.location.search || '');
      const forced = String(qs.get('ui_lang') || localStorage.getItem('papaleguas_ui_lang') || '').trim().toLowerCase().slice(0, 2);
      if (forced === 'pt') return { lang: 'pt', forced: true };
      if (['en', 'es', 'de', 'fr', 'it'].includes(forced)) return { lang: forced, forced: true };
    } catch (e) {}
    const nav = (navigator && (navigator.language || (navigator.languages && navigator.languages[0]))) || 'pt-BR';
    const base = String(nav).toLowerCase().slice(0, 2);
    if (base === 'pt') return { lang: 'pt', forced: false };
    if (['en', 'es', 'de', 'fr', 'it'].includes(base)) return { lang: base, forced: false };
    return { lang: 'en', forced: false };
  }

  const initInfo = detectInitialLang();
  let TARGET_LANG = initInfo.lang;
  window.__pplUiLang = TARGET_LANG;
  window.__pplUiLangForced = initInfo.forced;
  try {
    document.documentElement.lang = TARGET_LANG === 'pt' ? 'pt-BR' : TARGET_LANG;
  } catch (e) {}

  // Dicionário completo (chave exata em PT -> { en, es, de, fr, it })
  const DICT = {
    // Títulos de páginas
    'Papaléguas — Baixar Vídeo do YouTube, Assistir Sem Propaganda, Filmes Online e Música Online': {
      en: 'Papaléguas — Ad-Free Browser, Video Downloader, Online Movies & Free Music',
      es: 'Papaléguas — Navegador Sin Anuncios, Descargar Videos, Películas y Música Gratis',
      de: 'Papaléguas — Werbefreier Browser, Video-Downloader, Filme & Kostenlose Musik',
      fr: 'Papaléguas — Navigateur Sans Pub, Télécharger Vidéos, Films & Musique Gratuite',
      it: 'Papaléguas — Browser Senza Pubblicità, Scarica Video, Film e Musica Gratis'
    },
    'Papaléguas IA • Chat Oficial': {
      en: 'Papaléguas AI • Official Chat',
      es: 'Papaléguas IA • Chat Oficial',
      de: 'Papaléguas KI • Offizieller Chat',
      fr: 'Papaléguas IA • Chat Officiel',
      it: 'Papaléguas IA • Chat Ufficiale'
    },
    'Música Online Grátis Sem Propaganda — Ouvir e Baixar MP3 | Papaléguas Music': {
      en: 'Free Ad-Free Online Music — Stream & Download MP3 | Papaléguas Music',
      es: 'Música Online Gratis Sin Anuncios — Escuchar y Descargar MP3 | Papaléguas Music',
      de: 'Kostenlose Musik ohne Werbung — Streamen & MP3-Download | Papaléguas Music',
      fr: 'Musique en Ligne Gratuite Sans Pub — Écouter & Télécharger MP3 | Papaléguas Music',
      it: 'Musica Online Gratis Senza Pubblicità — Ascolta e Scarica MP3 | Papaléguas Music'
    },
    'Baixar Vídeo do YouTube e Assistir Sem Propaganda | Papaléguas BaixaTube': {
      en: 'Watch YouTube Ad-Free & Download Videos | Papaléguas BaixaTube',
      es: 'Ver YouTube Sin Anuncios y Descargar Videos | Papaléguas BaixaTube',
      de: 'YouTube ohne Werbung ansehen & Videos herunterladen | Papaléguas BaixaTube',
      fr: 'Regarder YouTube Sans Pub & Télécharger des Vidéos | Papaléguas BaixaTube',
      it: 'Guarda YouTube Senza Pubblicità e Scarica Video | Papaléguas BaixaTube'
    },
    'Papaléguas em Manutenção': {
      en: 'Papaléguas Under Maintenance',
      es: 'Papaléguas en Mantenimiento',
      de: 'Papaléguas im Wartungsmodus',
      fr: 'Papaléguas en Maintenance',
      it: 'Papaléguas in Manutenzione'
    },

    // Placeholders
    'Pergunte qualquer coisa para a Papaléguas IA...': {
      en: 'Ask Papaléguas AI anything...',
      es: 'Pregunta cualquier cosa a Papaléguas IA...',
      de: 'Frag Papaléguas KI irgendetwas...',
      fr: 'Demandez n’importe quoi à Papaléguas IA...',
      it: 'Chiedi qualsiasi cosa a Papaléguas IA...'
    },
    'Pesquise com privacidade ou acesse um site...': {
      en: 'Search privately or enter a website...',
      es: 'Busca con privacidad o ingresa un sitio...',
      de: 'Privat suchen oder Website eingeben...',
      fr: 'Recherchez en privé ou saisissez un site...',
      it: 'Cerca in privato o inserisci un sito...'
    },
    'Pesquise na web ou digite um endereço': {
      en: 'Search the web or type an address',
      es: 'Busca en la web o escribe una dirección',
      de: 'Im Web suchen oder Adresse eingeben',
      fr: 'Rechercher sur le web ou saisir une adresse',
      it: 'Cerca sul web o digita un indirizzo'
    },
    'O que você quer ouvir no Papaléguas Music?': {
      en: 'What do you want to listen to on Papaléguas Music?',
      es: '¿Qué quieres escuchar en Papaléguas Music?',
      de: 'Was möchtest du auf Papaléguas Music hören?',
      fr: 'Que voulez-vous écouter sur Papaléguas Music ?',
      it: 'Cosa vuoi ascoltare su Papaléguas Music?'
    },
    'Buscar no BaixaTube...': {
      en: 'Search on BaixaTube...',
      es: 'Buscar en BaixaTube...',
      de: 'Auf BaixaTube suchen...',
      fr: 'Rechercher sur BaixaTube...',
      it: 'Cerca su BaixaTube...'
    },
    'Buscar abas abertas, favoritos ou comandos rápidos...': {
      en: 'Search open tabs, bookmarks or quick commands...',
      es: 'Buscar pestañas abiertas, favoritos o comandos rápidos...',
      de: 'Offene Tabs, Lesezeichen oder Schnellbefehle suchen...',
      fr: 'Rechercher des onglets, favoris ou commandes rapides...',
      it: 'Cerca schede aperte, preferiti o comandi rapidi...'
    },
    'Digite ou toque no microfone para falar...': {
      en: 'Type or tap the microphone to speak...',
      es: 'Escribe o toca el micrófono para hablar...',
      de: 'Tippen oder Mikrofon antippen zum Sprechen...',
      fr: 'Tapez ou touchez le micro pour parler...',
      it: 'Digita o tocca il microfono per parlare...'
    },
    'Pesquisar música ou artista para adicionar...': {
      en: 'Search song or artist to add...',
      es: 'Buscar canción o artista para agregar...',
      de: 'Song oder Künstler zum Hinzufügen suchen...',
      fr: 'Rechercher un titre ou un artiste à ajouter...',
      it: 'Cerca brano o artista da aggiungere...'
    },
    'Nome da música...': { en: 'Song title...', es: 'Nombre de la canción...', de: 'Songtitel...', fr: 'Titre du morceau...', it: 'Titolo del brano...' },
    'Nome do artista...': { en: 'Artist name...', es: 'Nombre del artista...', de: 'Künstlername...', fr: 'Nom de l’artiste...', it: 'Nome dell’artista...' },
    'Digite o nome da nova pasta...': { en: 'Enter new folder name...', es: 'Nombre de la nueva carpeta...', de: 'Neuer Ordnername...', fr: 'Nom du nouveau dossier...', it: 'Nome della nuova cartella...' },
    'Digite o novo nome...': { en: 'Enter new name...', es: 'Escribe el nuevo nombre...', de: 'Neuen Namen eingeben...', fr: 'Saisissez le nouveau nom...', it: 'Inserisci il nuovo nome...' },

    // Navegação, Botões e Badges Principais
    'Aguarde um momento': { en: 'Please wait a moment', es: 'Espere un momento', de: 'Bitte einen Moment warten', fr: 'Veuillez patienter un instant', it: 'Attendere un momento' },
    'Aguarde um momento…': { en: 'Please wait a moment…', es: 'Espere un momento…', de: 'Bitte warten…', fr: 'Veuillez patienter…', it: 'Attendere…' },
    'Aguarde…': { en: 'Loading…', es: 'Cargando…', de: 'Laden…', fr: 'Chargement…', it: 'Caricamento…' },
    'Cancelar ✕': { en: 'Cancel ✕', es: 'Cancelar ✕', de: 'Abbrechen ✕', fr: 'Annuler ✕', it: 'Annulla ✕' },
    'Cancelar': { en: 'Cancel', es: 'Cancelar', de: 'Abbrechen', fr: 'Annuler', it: 'Annulla' },
    'Enviar': { en: 'Send', es: 'Enviar', de: 'Senden', fr: 'Envoyer', it: 'Invia' },
    'Pesquisar': { en: 'Search', es: 'Buscar', de: 'Suchen', fr: 'Rechercher', it: 'Cerca' },
    'Voltar': { en: 'Back', es: 'Volver', de: 'Zurück', fr: 'Retour', it: 'Indietro' },
    'Avançar': { en: 'Forward', es: 'Adelante', de: 'Vorwärts', fr: 'Avancer', it: 'Avanti' },
    'Recarregar': { en: 'Reload', es: 'Recargar', de: 'Neu laden', fr: 'Actualiser', it: 'Ricarica' },
    'Fechar': { en: 'Close', es: 'Cerrar', de: 'Schließen', fr: 'Fermer', it: 'Chiudi' },
    'Salvar': { en: 'Save', es: 'Guardar', de: 'Speichern', fr: 'Enregistrer', it: 'Salva' },
    'Limpar': { en: 'Clear', es: 'Limpiar', de: 'Leeren', fr: 'Effacer', it: 'Pulisci' },
    'Copiar': { en: 'Copy', es: 'Copiar', de: 'Kopieren', fr: 'Copier', it: 'Copia' },
    'Música': { en: 'Music', es: 'Música', de: 'Musik', fr: 'Musique', it: 'Musica' },
    'Músicas': { en: 'Music', es: 'Música', de: 'Musik', fr: 'Musique', it: 'Musica' },
    'Filmes': { en: 'Movies', es: 'Películas', de: 'Filme', fr: 'Films', it: 'Film' },
    'Baixar App': { en: 'Download App', es: 'Descargar App', de: 'App herunterladen', fr: 'Télécharger l’App', it: 'Scarica App' },
    'Sem Anúncios': { en: 'Ad-Free', es: 'Sin Anuncios', de: 'Werbefrei', fr: 'Sans Pub', it: 'Senza Pubblicità' },
    'Anúncios Permitidos': { en: 'Ads Allowed', es: 'Anuncios Permitidos', de: 'Werbung erlaubt', fr: 'Pubs autorisées', it: 'Annunci consentiti' },
    'Modo Privado': { en: 'Private Mode', es: 'Modo Privado', de: 'Privatmodus', fr: 'Mode Privé', it: 'Modalità Privata' },
    'Privacidade': { en: 'Privacy', es: 'Privacidad', de: 'Datenschutz', fr: 'Confidentialité', it: 'Privacy' },
    'Favoritos': { en: 'Bookmarks', es: 'Favoritos', de: 'Lesezeichen', fr: 'Favoris', it: 'Preferiti' },
    'Histórico': { en: 'History', es: 'Historial', de: 'Verlauf', fr: 'Historique', it: 'Cronologia' },
    'Downloads': { en: 'Downloads', es: 'Descargas', de: 'Downloads', fr: 'Téléchargements', it: 'Download' },
    'Configurações': { en: 'Settings', es: 'Configuración', de: 'Einstellungen', fr: 'Paramètres', it: 'Impostazioni' },
    'Nova Aba': { en: 'New Tab', es: 'Nueva Pestaña', de: 'Neuer Tab', fr: 'Nouvel Onglet', it: 'Nuova Scheda' },
    'Adicionar': { en: 'Add', es: 'Agregar', de: 'Hinzufügen', fr: 'Ajouter', it: 'Aggiungi' },
    'Notícias de hoje': { en: 'Today’s News', es: 'Noticias de hoy', de: 'Nachrichten heute', fr: 'Actualités du jour', it: 'Notizie di oggi' },
    '🔍 Notícias de hoje': { en: '🔍 Today’s News', es: '🔍 Noticias de hoy', de: '🔍 Nachrichten heute', fr: '🔍 Actualités du jour', it: '🔍 Notizie di oggi' },
    'Online • Motor PPL + IA': { en: 'Online • PPL + AI Engine', es: 'En línea • Motor PPL + IA', de: 'Online • PPL + KI-Engine', fr: 'En ligne • Moteur PPL + IA', it: 'Online • Motore PPL + IA' },
    'Online • Motor PPL': { en: 'Online • PPL Engine', es: 'En línea • Motor PPL', de: 'Online • PPL-Engine', fr: 'En ligne • Moteur PPL', it: 'Online • Motore PPL' },
    'DJ Papaléguas IA': { en: 'DJ Papaléguas AI', es: 'DJ Papaléguas IA', de: 'DJ Papaléguas KI', fr: 'DJ Papaléguas IA', it: 'DJ Papaléguas IA' },
    'IA Recomenda': { en: 'AI Recommends', es: 'IA Recomienda', de: 'KI empfiehlt', fr: 'IA Recommande', it: 'IA Consiglia' },
    'Eu crio a playlist só com o que você pedir. Escolha a quantidade e diga a música, o artista ou o estilo. Não coloco nada além disso.': {
      en: 'I build a playlist with only what you ask for. Choose the track count and tell me the song, artist, or genre.',
      es: 'Creo la playlist solo con lo que pidas. Elige la cantidad y dime la canción, el artista o el estilo.',
      de: 'Ich erstelle eine Playlist genau nach deinem Wunsch. Wähle die Anzahl und nenne Song, Künstler oder Genre.',
      fr: 'Je crée la playlist exactement selon vos envies. Choisissez le nombre de titres et indiquez un morceau, artiste ou style.',
      it: 'Creo la playlist solo con ciò che chiedi. Scegli il numero di brani e dimmi canzone, artista o genere.'
    },
    'Quantidade': { en: 'Tracks', es: 'Cantidad', de: 'Anzahl', fr: 'Nombre', it: 'Quantità' },
    'músicas': { en: 'songs', es: 'canciones', de: 'Songs', fr: 'titres', it: 'brani' },
    'O DJ está respondendo...': { en: 'DJ is replying...', es: 'El DJ está respondiendo...', de: 'DJ antwortet...', fr: 'Le DJ répond...', it: 'Il DJ sta rispondendo...' },
    '🎧 DJ Papaléguas conhecendo e verificando a música antes de tocar...': {
      en: '🎧 DJ Papaléguas checking & verifying the track before playing...',
      es: '🎧 DJ Papaléguas conociendo y verificando la canción antes de reproducir...',
      de: '🎧 DJ Papaléguas prüft den Song vor dem Abspielen...',
      fr: '🎧 DJ Papaléguas vérifie le titre avant de le lancer...',
      it: '🎧 DJ Papaléguas verifica il brano prima di riprodurlo...'
    },
    'Voz': { en: 'Voice', es: 'Voz', de: 'Stimme', fr: 'Voix', it: 'Voce' },
    'Início': { en: 'Home', es: 'Inicio', de: 'Start', fr: 'Accueil', it: 'Home' },
    'Explorar': { en: 'Explore', es: 'Explorar', de: 'Entdecken', fr: 'Explorer', it: 'Esplora' },
    'Biblioteca': { en: 'Library', es: 'Biblioteca', de: 'Mediathek', fr: 'Bibliothèque', it: 'Libreria' },
    'Em Alta': { en: 'Trending', es: 'Tendencias', de: 'Trends', fr: 'Tendances', it: 'Di tendenza' },
    'Mais Tocadas': { en: 'Top Charts', es: 'Más Escuchadas', de: 'Top-Charts', fr: 'Les Plus Écoutées', it: 'Più Ascoltate' },
    'Minhas Playlists': { en: 'My Playlists', es: 'Mis Playlists', de: 'Meine Playlists', fr: 'Mes Playlists', it: 'Le Mie Playlist' },
    'Criar Playlist': { en: 'Create Playlist', es: 'Crear Playlist', de: 'Playlist erstellen', fr: 'Créer une Playlist', it: 'Crea Playlist' },
    'Tocar': { en: 'Play', es: 'Reproducir', de: 'Abspielen', fr: 'Lire', it: 'Riproduci' },
    'Pausar': { en: 'Pause', es: 'Pausar', de: 'Pause', fr: 'Pause', it: 'Pausa' },
    'Baixar MP3': { en: 'Download MP3', es: 'Descargar MP3', de: 'MP3 herunterladen', fr: 'Télécharger MP3', it: 'Scarica MP3' },
    'Baixar Vídeo': { en: 'Download Video', es: 'Descargar Video', de: 'Video herunterladen', fr: 'Télécharger Vidéo', it: 'Scarica Video' },
    'Atualização em andamento': { en: 'Update in progress', es: 'Actualización en curso', de: 'Update läuft', fr: 'Mise à jour en cours', it: 'Aggiornamento in corso' },
    'Papaléguas em manutenção': { en: 'Papaléguas under maintenance', es: 'Papaléguas en mantenimiento', de: 'Papaléguas im Wartungsmodus', fr: 'Papaléguas en maintenance', it: 'Papaléguas in manutenzione' },
    'Tentar novamente agora': { en: 'Try again now', es: 'Intentar de nuevo ahora', de: 'Jetzt erneut versuchen', fr: 'Réessayer maintenant', it: 'Riprova ora' },
    'Tentando reconectar automaticamente em alguns segundos…': {
      en: 'Trying to reconnect automatically in a few seconds…',
      es: 'Intentando reconectar automáticamente en unos segundos…',
      de: 'Automatische Wiederverbindung in wenigen Sekunden…',
      fr: 'Reconnexion automatique dans quelques secondes…',
      it: 'Riconnessione automatica tra pochi secondi…'
    },
    'Top 10 Em Alta no Google Trends:': { en: 'Top 10 Trending on Google:', es: 'Top 10 Tendencias en Google:', de: 'Top 10 Trends bei Google:', fr: 'Top 10 Tendances Google :', it: 'Top 10 Tendenze su Google:' },
    'Assuntos mais pesquisados no Google hoje junto com as notícias': {
      en: 'Most searched topics on Google today with news',
      es: 'Temas más buscados en Google hoy con noticias',
      de: 'Meistgesuchte Themen heute bei Google mit Nachrichten',
      fr: 'Sujets les plus recherchés sur Google aujourd’hui',
      it: 'Argomenti più cercati su Google oggi con notizie'
    },
    'Últimas Notícias': {
      en: 'Latest News',
      es: 'Últimas Noticias',
      de: 'Aktuelle Nachrichten',
      fr: 'Dernières Actualités',
      it: 'Ultime Notizie'
    },
    'Principais notícias importantes das últimas 24h — clique para pesquisar': {
      en: 'Top important headlines from the last 24h — click to search',
      es: 'Principales noticias importantes de las últimas 24h — clic para buscar',
      de: 'Die wichtigsten Schlagzeilen der letzten 24 Std. — zum Suchen klicken',
      fr: 'Les principales actualités importantes des dernières 24h — cliquez pour rechercher',
      it: 'Principali notizie importanti delle ultime 24h — clicca per cercare'
    },
    'Sugestão de pesquisa do Papaléguas IA': {
      en: 'Papaléguas AI Search Suggestions',
      es: 'Sugerencias de búsqueda de Papaléguas IA',
      de: 'Papaléguas KI-Suchvorschläge',
      fr: 'Suggestions de recherche Papaléguas IA',
      it: 'Suggerimenti di ricerca Papaléguas IA'
    },
    'Últimas 24h': { en: 'Last 24h', es: 'Últimas 24h', de: 'Letzte 24 Std.', fr: 'Dernières 24h', it: 'Ultime 24h' },
    'Conteúdo das últimas 24h pesquisado pela IA — clique para pesquisar': {
      en: 'Content researched by AI in the last 24h — click to search',
      es: 'Contenido investigado por la IA en las últimas 24h — clic para buscar',
      de: 'Von KI in den letzten 24 Std. recherchiert — zum Suchen klicken',
      fr: 'Contenu analysé par l’IA ces dernières 24h — cliquez pour rechercher',
      it: 'Contenuti analizzati dall’IA nelle ultime 24h — clicca per cercare'
    },
    'Sugestão': { en: 'Suggestion', es: 'Sugerencia', de: 'Vorschlag', fr: 'Suggestion', it: 'Suggerimento' },
    '💡 Sugestão': { en: '💡 Suggestion', es: '💡 Sugerencia', de: '💡 Vorschlag', fr: '💡 Suggestion', it: '💡 Suggerimento' },
    '🔗 Resumir link': { en: '🔗 Summarize link', es: '🔗 Resumir enlace', de: '🔗 Link zusammenfassen', fr: '🔗 Résumer un lien', it: '🔗 Riassumi link' },
    '📋 Copiar': { en: '📋 Copy', es: '📋 Copiar', de: '📋 Kopieren', fr: '📋 Copier', it: '📋 Copia' },
    '✓ Copiado!': { en: '✓ Copied!', es: '✓ ¡Copiado!', de: '✓ Kopiert!', fr: '✓ Copié !', it: '✓ Copiato!' },
    'Colar link para extrair, aprender e resumir com a IA': {
      en: 'Paste a link to extract, learn & summarize with AI',
      es: 'Pega un enlace para extraer, aprender y resumir con IA',
      de: 'Link einfügen zum Extrahieren, Lernen & Zusammenfassen',
      fr: 'Collez un lien pour extraire, apprendre et résumer avec l’IA',
      it: 'Incolla un link per estrarre, imparare e riassumere con l’IA'
    },
    'BTC e Dólar': { en: 'BTC & USD', es: 'BTC y Dólar', de: 'BTC & Dollar', fr: 'BTC & Dollar', it: 'BTC e Dollaro' },
    'Toca rock': { en: 'Play rock', es: 'Pon rock', de: 'Rock spielen', fr: 'Jouer du rock', it: 'Metti rock' },
    'Baixe o App Papaléguas Oficial': {
      en: 'Download Official Papaléguas App',
      es: 'Descarga la App Oficial Papaléguas',
      de: 'Offizielle Papaléguas App herunterladen',
      fr: 'Téléchargez l’App Officielle Papaléguas',
      it: 'Scarica l’App Ufficiale Papaléguas'
    },
    'Sem propagandas, toca com a tela apagada e com o ícone do Papaléguas no player!': {
      en: 'Ad-free, plays with screen off and full background player support!',
      es: 'Sin anuncios, reproduce con pantalla apagada y controles en el reproductor.',
      de: 'Werbefrei, Wiedergabe bei ausgeschaltetem Bildschirm und Hintergrund-Player!',
      fr: 'Sans pub, lecture écran éteint avec le lecteur en arrière-plan !',
      it: 'Senza pubblicità, riproduzione a schermo spento e controlli player!'
    },
    'Baixar App Agora': { en: 'Download App Now', es: 'Descargar App Ahora', de: 'App jetzt laden', fr: 'Télécharger l’App', it: 'Scarica App Ora' },
    'Agora não': { en: 'Not now', es: 'Ahora no', de: 'Später', fr: 'Plus tard', it: 'Non ora' },
    'Papaléguas IA está pensando...': {
      en: 'Papaléguas AI is thinking...',
      es: 'Papaléguas IA está pensando...',
      de: 'Papaléguas KI denkt nach...',
      fr: 'Papaléguas IA réfléchit...',
      it: 'Papaléguas IA sta pensando...'
    },
    'Fonte:': { en: 'Source:', es: 'Fuente:', de: 'Quelle:', fr: 'Source :', it: 'Fonte:' },
    'Memória Papaléguas IA': { en: 'Papaléguas AI Memory', es: 'Memoria Papaléguas IA', de: 'Papaléguas KI-Speicher', fr: 'Mémoire Papaléguas IA', it: 'Memoria Papaléguas IA' },
    'Buscar': { en: 'Search', es: 'Buscar', de: 'Suchen', fr: 'Rechercher', it: 'Cerca' },
    'Sugestões': { en: 'Suggestions', es: 'Sugerencias', de: 'Vorschläge', fr: 'Suggestions', it: 'Suggerimenti' },
    '🧅 Ativar Modo Tor (Anônimo Extra)': {
      en: '🧅 Enable Tor Mode (Extra Anonymity)',
      es: '🧅 Activar Modo Tor (Anonimato Extra)',
      de: '🧅 Tor-Modus aktivieren (Extra-Anonymität)',
      fr: '🧅 Activer le Mode Tor (Anonymat Extra)',
      it: '🧅 Attiva Modalità Tor (Anonimato Extra)'
    },
    '⚛️ Voltar ao Modo PPL-PQC Rápido': {
      en: '⚛️ Back to Fast PPL-PQC Mode',
      es: '⚛️ Volver al Modo Rápido PPL-PQC',
      de: '⚛️ Zurück zum schnellen PPL-PQC-Modus',
      fr: '⚛️ Retour au Mode Rapide PPL-PQC',
      it: '⚛️ Torna alla Modalità Rapida PPL-PQC'
    },

    // Chat, Cabeçalho, Acessibilidade e Meus Estudos
    'Arquivo': { en: 'File', es: 'Archivo', de: 'Datei', fr: 'Fichier', it: 'File' },
    'Memória': { en: 'Memory', es: 'Memoria', de: 'Speicher', fr: 'Mémoire', it: 'Memoria' },
    'Nova': { en: 'New', es: 'Nueva', de: 'Neu', fr: 'Nouveau', it: 'Nuova' },
    'Tema': { en: 'Theme', es: 'Tema', de: 'Design', fr: 'Thème', it: 'Tema' },
    'Meus Estudos': { en: 'My Studies', es: 'Mis Estudios', de: 'Meine Studien', fr: 'Mes Études', it: 'I Miei Studi' },
    'IA Offline': { en: 'Offline AI', es: 'IA Offline', de: 'Offline-KI', fr: 'IA Hors-ligne', it: 'IA Offline' },
    'Estudar': { en: 'Study', es: 'Estudiar', de: 'Lernen', fr: 'Étudier', it: 'Studia' },
    'Navegador': { en: 'Browser', es: 'Navegador', de: 'Browser', fr: 'Navigateur', it: 'Browser' },
    'Remover': { en: 'Remove', es: 'Quitar', de: 'Entfernen', fr: 'Supprimer', it: 'Rimuovi' },
    'Remover anexo': { en: 'Remove attachment', es: 'Quitar adjunto', de: 'Anhang entfernen', fr: 'Supprimer la pièce jointe', it: 'Rimuovi allegato' },
    'Nenhum arquivo': { en: 'No file selected', es: 'Ningún archivo', de: 'Keine Datei', fr: 'Aucun fichier', it: 'Nessun file' },
    'Conversas Salvas': { en: 'Saved Chats', es: 'Conversaciones Guardadas', de: 'Gespeicherte Chats', fr: 'Discussions Enregistrées', it: 'Chat Salvate' },
    'Conversas salvas': { en: 'Saved chats', es: 'Conversaciones guardadas', de: 'Gespeicherte Chats', fr: 'Discussions enregistrées', it: 'Chat salvate' },
    'Assistente oficial • Pesquisa em tempo real, Mercado, Músicas, BaixaTube e Filmes': {
      en: 'Official assistant • Live Search, Markets, Music, BaixaTube & Movies',
      es: 'Asistente oficial • Búsqueda en vivo, Mercado, Música, BaixaTube y Películas',
      de: 'Offizieller Assistent • Live-Suche, Märkte, Musik, BaixaTube & Filme',
      fr: 'Assistant officiel • Recherche en direct, Marchés, Musique, BaixaTube & Films',
      it: 'Assistente ufficiale • Ricerca live, Mercati, Musica, BaixaTube e Film'
    },
    'Ativar/Desativar voz da Papaléguas IA': {
      en: 'Toggle Papaléguas AI voice',
      es: 'Activar/Desactivar voz de Papaléguas IA',
      de: 'Papaléguas KI-Stimme ein-/ausschalten',
      fr: 'Activer/Désactiver la voix de Papaléguas IA',
      it: 'Attiva/Disattiva voce Papaléguas IA'
    },
    'Alternar tema Claro/Escuro': {
      en: 'Switch Light/Dark theme',
      es: 'Cambiar tema Claro/Oscuro',
      de: 'Hell-/Dunkel-Design wechseln',
      fr: 'Basculer thème Clair/Sombre',
      it: 'Cambia tema Chiaro/Scuro'
    },
    'Iniciar nova conversa': { en: 'Start new chat', es: 'Iniciar nueva conversación', de: 'Neuen Chat starten', fr: 'Nouvelle discussion', it: 'Inizia nuova chat' },
    'Fechar janela do chat': { en: 'Close chat window', es: 'Cerrar ventana de chat', de: 'Chatfenster schließen', fr: 'Fermer la fenêtre de chat', it: 'Chiudi finestra chat' },
    'Voltar para o navegador Papaléguas': { en: 'Back to Papaléguas Browser', es: 'Volver al navegador Papaléguas', de: 'Zurück zum Papaléguas-Browser', fr: 'Retour au navigateur Papaléguas', it: 'Torna al browser Papaléguas' },
    'Baixar App Oficial Papaléguas': { en: 'Download Official Papaléguas App', es: 'Descargar App Oficial Papaléguas', de: 'Offizielle Papaléguas App laden', fr: 'Télécharger l’App Officielle Papaléguas', it: 'Scarica App Ufficiale Papaléguas' },
    'Anexar arquivo (PDF, TXT, CSV, JSON ou código)': {
      en: 'Attach file (PDF, TXT, CSV, JSON or code)',
      es: 'Adjuntar archivo (PDF, TXT, CSV, JSON o código)',
      de: 'Datei anhängen (PDF, TXT, CSV, JSON oder Code)',
      fr: 'Joindre un fichier (PDF, TXT, CSV, JSON ou code)',
      it: 'Allega file (PDF, TXT, CSV, JSON o codice)'
    },
    'Forçar busca na Web em tempo real com fontes': {
      en: 'Force live Web search with sources',
      es: 'Forzar búsqueda web en tiempo real con fuentes',
      de: 'Live-Websuche mit Quellen erzwingen',
      fr: 'Forcer la recherche Web en direct avec sources',
      it: 'Forza ricerca Web in tempo reale con fonti'
    },
    'Memória Pessoal (o que a IA lembra sobre você)': {
      en: 'Personal Memory (what AI remembers about you)',
      es: 'Memoria Personal (lo que la IA recuerda de ti)',
      de: 'Persönlicher Speicher (was die KI über dich weiß)',
      fr: 'Mémoire Personnelle (ce que l’IA retient de vous)',
      it: 'Memoria Personale (ciò che l’IA ricorda di te)'
    },
    'Falar por voz com a Papaléguas IA': {
      en: 'Talk by voice with Papaléguas AI',
      es: 'Hablar por voz con Papaléguas IA',
      de: 'Per Sprache mit Papaléguas KI sprechen',
      fr: 'Parler à la voix avec Papaléguas IA',
      it: 'Parla con la voce con Papaléguas IA'
    },
    'Assuntos anteriores': { en: 'Previous topics', es: 'Temas anteriores', de: 'Vorherige Themen', fr: 'Sujets précédents', it: 'Argomenti precedenti' },
    'Próximos assuntos': { en: 'Next topics', es: 'Siguientes temas', de: 'Nächste Themen', fr: 'Sujets suivants', it: 'Argomenti successivi' },
    'Próximos assuntos pesquisados': { en: 'Next searched topics', es: 'Siguientes temas buscados', de: 'Nächste gesuchte Themen', fr: 'Sujets recherchés suivants', it: 'Prossimi argomenti cercati' },
    'Voltar para a Home': { en: 'Back to Home', es: 'Volver al Inicio', de: 'Zurück zur Startseite', fr: 'Retour à l’accueil', it: 'Torna alla Home' },
    'Mensagem para a Papaléguas IA': { en: 'Message to Papaléguas AI', es: 'Mensaje para Papaléguas IA', de: 'Nachricht an Papaléguas KI', fr: 'Message pour Papaléguas IA', it: 'Messaggio per Papaléguas IA' },
    'Chat Oficial Papaléguas IA': { en: 'Papaléguas AI Official Chat', es: 'Chat Oficial Papaléguas IA', de: 'Offizieller Papaléguas KI-Chat', fr: 'Chat Officiel Papaléguas IA', it: 'Chat Ufficiale Papaléguas IA' },
    'Histórico de conversas': { en: 'Chat history', es: 'Historial de conversaciones', de: 'Chatverlauf', fr: 'Historique des discussions', it: 'Cronologia chat' },
    'Meus Estudos da IA Pessoal': { en: 'Personal AI Studies', es: 'Estudios de IA Personal', de: 'Persönliche KI-Studien', fr: 'Études IA Personnelle', it: 'Studi IA Personale' },
    'IA Offline no Celular': { en: 'Offline AI on Mobile', es: 'IA Offline en el Móvil', de: 'Offline-KI auf dem Handy', fr: 'IA Hors-ligne sur Mobile', it: 'IA Offline su Mobile' },
    'Anterior': { en: 'Previous', es: 'Anterior', de: 'Zurück', fr: 'Précédent', it: 'Precedente' },
    'Próximo': { en: 'Next', es: 'Siguiente', de: 'Weiter', fr: 'Suivant', it: 'Successivo' },
    'Anexar arquivo': { en: 'Attach file', es: 'Adjuntar archivo', de: 'Datei anhängen', fr: 'Joindre un fichier', it: 'Allega file' },
    'Buscar na Web ao vivo': { en: 'Live Web Search', es: 'Búsqueda Web en vivo', de: 'Live-Websuche', fr: 'Recherche Web en direct', it: 'Ricerca Web live' },
    'Memória Pessoal': { en: 'Personal Memory', es: 'Memoria Personal', de: 'Persönlicher Speicher', fr: 'Mémoire Personnelle', it: 'Memoria Personale' },
    'Falar por voz': { en: 'Speak by voice', es: 'Hablar por voz', de: 'Per Sprache sprechen', fr: 'Parler à la voix', it: 'Parla con la voce' },
    'Limpar conversa': { en: 'Clear conversation', es: 'Limpiar conversación', de: 'Unterhaltung leeren', fr: 'Effacer la conversation', it: 'Cancella conversazione' },
    'Abrir BaixaTube': { en: 'Open BaixaTube', es: 'Abrir BaixaTube', de: 'BaixaTube öffnen', fr: 'Ouvrir BaixaTube', it: 'Apri BaixaTube' },
    'Abrir Papaléguas Music': { en: 'Open Papaléguas Music', es: 'Abrir Papaléguas Music', de: 'Papaléguas Music öffnen', fr: 'Ouvrir Papaléguas Music', it: 'Apri Papaléguas Music' },
    'Abrir Filmes Online': { en: 'Open Online Movies', es: 'Abrir Películas Online', de: 'Online-Filme öffnen', fr: 'Ouvrir Films en ligne', it: 'Apri Film Online' },
    'Baixar App Papaléguas': { en: 'Download Papaléguas App', es: 'Descargar App Papaléguas', de: 'Papaléguas App laden', fr: 'Télécharger l’App Papaléguas', it: 'Scarica App Papaléguas' },
    'Estudar novidades e trazer resultados': {
      en: 'Study news and bring results',
      es: 'Estudiar novedades y traer resultados',
      de: 'Neuigkeiten lernen und Ergebnisse liefern',
      fr: 'Étudier les nouveautés et apporter des résultats',
      it: 'Studia novità e porta risultati'
    },
    'Ou digite um tema (ex: Python, Flamengo, Receitas...)': {
      en: 'Or type a topic (e.g. Python, Football, Recipes...)',
      es: 'O escribe un tema (ej: Python, Fútbol, Recetas...)',
      de: 'Oder Thema eingeben (z. B. Python, Fußball, Rezepte...)',
      fr: 'Ou saisissez un thème (ex : Python, Football, Recettes...)',
      it: 'Oppure digita un argomento (es: Python, Calcio, Ricette...)'
    },
    'Cole um link/site para eu estudar (ex: https://...)': {
      en: 'Paste a link/site for me to study (e.g. https://...)',
      es: 'Pega un enlace/sitio para estudiar (ej: https://...)',
      de: 'Link/Website zum Lernen einfügen (z. B. https://...)',
      fr: 'Collez un lien/site à étudier (ex : https://...)',
      it: 'Incolla un link/sito da studiare (es: https://...)'
    },
    'Outro tema ou cole um link (https://...) para eu estudar': {
      en: 'Another topic or paste a link (https://...) to study',
      es: 'Otro tema o pega un enlace (https://...) para estudiar',
      de: 'Anderes Thema oder Link (https://...) zum Lernen einfügen',
      fr: 'Autre thème ou collez un lien (https://...) à étudier',
      it: 'Altro argomento o incolla un link (https://...) da studiare'
    }
  };

  // Substituições parciais seguras para textos compostos (ex: botões com ícone + texto)
  const PARTIAL_RULES = [
    [/^Fechar abas \((\d+)\)$/, { en: 'Close tabs ($1)', es: 'Cerrar pestañas ($1)', de: 'Tabs schließen ($1)', fr: 'Fermer onglets ($1)', it: 'Chiudi schede ($1)' }],
    [/^Bloqueados \((\d+)\)$/, { en: 'Blocked ($1)', es: 'Bloqueados ($1)', de: 'Blockiert ($1)', fr: 'Bloqués ($1)', it: 'Bloccati ($1)' }],
    [/^🔥 Assuntos em Alta Hoje.*$/, { en: '🔥 Trending Topics Today', es: '🔥 Tendencias de Hoy', de: '🔥 Aktuelle Trends heute', fr: '🔥 Tendances du Jour', it: '🔥 Tendenze di Oggi' }],
    [/^Privacidade • .*$/, { en: 'Privacy • PPL Quantum Tunnel & Tor', es: 'Privacidad • Túnel PPL y Tor', de: 'Datenschutz • PPL-Tunnel & Tor', fr: 'Confidentialité • Tunnel PPL & Tor', it: 'Privacy • Tunnel PPL e Tor' }],
    [/^🔗 Abrir \((.+)\)$/, { en: '🔗 Open ($1)', es: '🔗 Abrir ($1)', de: '🔗 Öffnen ($1)', fr: '🔗 Ouvrir ($1)', it: '🔗 Apri ($1)' }],
    [/^Olá! ⚡ Sou a$/, { en: 'Hi! ⚡ I am', es: '¡Hola! ⚡ Soy', de: 'Hallo! ⚡ Ich bin', fr: 'Bonjour ! ⚡ Je suis', it: 'Ciao! ⚡ Sono' }],
    [/^, sua inteligência artificial e agente oficial\.$/, { en: ', your official AI assistant.', es: ', tu inteligencia artificial oficial.', de: ', dein offizieller KI-Assistent.', fr: ', votre assistant IA officiel.', it: ', la tua IA ufficiale.' }],
    [/^, sua inteligência artificial e agente oficial\. Recomendo baixar o nosso$/, { en: ', your official AI assistant. We recommend downloading our', es: ', tu IA oficial. Te recomendamos descargar nuestra', de: ', dein offizieller KI-Assistent. Lade unsere', fr: ', votre IA officielle. Téléchargez notre', it: ', la tua IA ufficiale. Scarica la nostra' }],
    [/^App Oficial$/, { en: 'Official App', es: 'App Oficial', de: 'Offizielle App', fr: 'App Officielle', it: 'App Ufficiale' }],
    [/^App Oficial Papaléguas$/, { en: 'Official Papaléguas App', es: 'App Oficial Papaléguas', de: 'Offizielle Papaléguas App', fr: 'App Officielle Papaléguas', it: 'App Ufficiale Papaléguas' }],
    [/^para usar em tela cheia, sem anúncios e com som em 2º plano \((?:até )?com a tela apagada\):$/, { en: 'for full screen, ad-free use and background audio:', es: 'para pantalla completa, sin anuncios y audio en segundo plano:', de: 'für Vollbild, werbefreie Nutzung und Hintergrund-Audio:', fr: 'pour le plein écran, sans pub et l’audio en arrière-plan :', it: 'per schermo intero, senza pubblicità e audio in background:' }],
    [/^, sua inteligência artificial e agente oficial\.[\s\S]*Recomendo baixar o nosso$/, { en: ', your official AI assistant. We recommend downloading our', es: ', tu inteligencia artificial oficial. Te recomendamos descargar nuestra', de: ', dein offizieller KI-Assistent. Lade unsere', fr: ', votre assistant IA officiel. Téléchargez notre', it: ', la tua IA ufficiale. Scarica la nostra' }],
    [/^Pergunte qualquer coisa ou me peça para tocar músicas no$/, { en: 'Ask anything or tell me to play music on', es: 'Pregunta cualquier cosa o pídeme música en', de: 'Frag irgendetwas oder lass mich Musik spielen im', fr: 'Demandez n’importe quoi ou lancez de la musique sur', it: 'Chiedi qualsiasi cosa o ascolta musica su' }],
    [/^, buscar vídeos no$/, { en: ', search videos on', es: ', buscar videos en', de: ', Videos suchen auf', fr: ', chercher des vidéos sur', it: ', cerca video su' }],
    [/^, abrir$/, { en: ', open', es: ', abrir', de: ', öffnen', fr: ', ouvrir', it: ', apri' }],
    [/^, analisar o$/, { en: ', analyze the', es: ', analizar el', de: ', analysiere den', fr: ', analyser le', it: ', analizza il' }],
    [/^Mercado Financeiro$/, { en: 'Financial Market', es: 'Mercado Financiero', de: 'Finanzmarkt', fr: 'Marché Financier', it: 'Mercato Finanziario' }],
    [/^ou pesquisar na web em tempo real!$/, { en: 'or search the web in real time!', es: 'o buscar en la web en tiempo real!', de: 'oder live im Web suchen!', fr: 'ou rechercher sur le web en temps réel !', it: 'o cercare sul web in tempo reale!' }]
  ];

  function translateString(raw) {
    if (!raw || typeof raw !== 'string' || TARGET_LANG === 'pt') return raw;
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    const hit = DICT[trimmed];
    if (hit && hit[TARGET_LANG]) {
      return raw.replace(trimmed, hit[TARGET_LANG]);
    }
    // Verifica ícone + espaço + texto exato (ex: "🎵 Música", "🎬 Filmes", "📋 Copiar")
    const iconMatch = trimmed.match(/^([^\wÀ-ÿ]{1,6}\s+)(.+)$/);
    if (iconMatch) {
      const innerHit = DICT[iconMatch[2].trim()];
      if (innerHit && innerHit[TARGET_LANG]) {
        return raw.replace(trimmed, iconMatch[1] + innerHit[TARGET_LANG]);
      }
    }
    for (const [re, map] of PARTIAL_RULES) {
      if (re.test(trimmed) && map[TARGET_LANG]) {
        return raw.replace(trimmed, trimmed.replace(re, map[TARGET_LANG]));
      }
    }
    return raw;
  }

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'NOSCRIPT', 'SVG']);

  function translateElementAttrs(el) {
    if (!el || !el.hasAttribute) return;
    if (el.hasAttribute('placeholder')) {
      const p = el.getAttribute('placeholder');
      const np = translateString(p);
      if (np !== p) el.setAttribute('placeholder', np);
    }
    if (el.hasAttribute('title')) {
      const t = el.getAttribute('title');
      const nt = translateString(t);
      if (nt !== t) el.setAttribute('title', nt);
    }
    if (el.hasAttribute('aria-label')) {
      const a = el.getAttribute('aria-label');
      const na = translateString(a);
      if (na !== a) el.setAttribute('aria-label', na);
    }
  }

  function translateSubtree(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      const parentTag = root.parentElement ? root.parentElement.tagName : '';
      if (SKIP_TAGS.has(parentTag)) return;
      if (root.parentElement && root.parentElement.closest && root.parentElement.closest('.chat-msg-text, .pl-agent-msg-body')) return;
      const next = translateString(root.nodeValue);
      if (next !== root.nodeValue) root.nodeValue = next;
      return;
    }
    if (root.nodeType !== 1) return;
    if (root.tagName === 'TEXTAREA') {
      translateElementAttrs(root);
      return;
    }
    if (SKIP_TAGS.has(root.tagName)) return;

    translateElementAttrs(root);

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null);
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === 3) {
        const pTag = node.parentElement ? node.parentElement.tagName : '';
        if (!SKIP_TAGS.has(pTag) && !(node.parentElement && node.parentElement.closest && node.parentElement.closest('.chat-msg-text, .pl-agent-msg-body'))) {
          const next = translateString(node.nodeValue);
          if (next !== node.nodeValue) node.nodeValue = next;
        }
      } else if (node.nodeType === 1) {
        if (node.tagName === 'TEXTAREA' || !SKIP_TAGS.has(node.tagName)) {
          translateElementAttrs(node);
        }
      }
      node = walker.nextNode();
    }
  }

  function applyPageTranslation() {
    if (TARGET_LANG === 'pt') return;
    if (document.title) {
      const nt = translateString(document.title);
      if (nt !== document.title) document.title = nt;
    }
    if (document.body) translateSubtree(document.body);
  }

  let mutTimer = null;
  const pendingNodes = new Set();
  const observer = new MutationObserver((mutations) => {
    if (TARGET_LANG === 'pt') return;
    for (const m of mutations) {
      if (m.type === 'childList') {
        m.addedNodes.forEach((n) => pendingNodes.add(n));
      } else if (m.type === 'characterData' && m.target) {
        pendingNodes.add(m.target);
      }
    }
    if (!mutTimer) {
      mutTimer = setTimeout(() => {
        mutTimer = null;
        const batch = Array.from(pendingNodes);
        pendingNodes.clear();
        for (const n of batch) translateSubtree(n);
      }, 60);
    }
  });

  let observerStarted = false;
  function ensureObserverStarted() {
    if (observerStarted || TARGET_LANG === 'pt' || !document.body) return;
    observerStarted = true;
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      applyPageTranslation();
      ensureObserverStarted();
    }, { once: true });
  } else {
    applyPageTranslation();
    ensureObserverStarted();
  }

  // Consulta país/idioma real do servidor (/api/client-locale via cf-ipcountry / Geo-IP Tor):
  // Garante tradução automática mesmo quando acessando via Tor/VPN de outro país em aparelho PT-BR!
  if (!initInfo.forced && typeof fetch === 'function') {
    fetch('/api/client-locale', { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : null)
      .then((loc) => {
        if (!loc || !loc.ok || !loc.lang) return;
        window.__pplClientLocale = loc;
        const srvLang = String(loc.lang).toLowerCase().slice(0, 2);
        if (['pt', 'en', 'es', 'de', 'fr', 'it'].includes(srvLang) && srvLang !== TARGET_LANG) {
          TARGET_LANG = srvLang;
          window.__pplUiLang = TARGET_LANG;
          try { document.documentElement.lang = TARGET_LANG === 'pt' ? 'pt-BR' : TARGET_LANG; } catch (e) {}
          if (TARGET_LANG !== 'pt') {
            applyPageTranslation();
            ensureObserverStarted();
          }
        }
        try { window.dispatchEvent(new CustomEvent('ppl-locale-ready', { detail: loc })); } catch (e) {}
      })
      .catch(() => {});
  }

  window.__pplTranslateText = translateString;
  window.pplI18n = {
    t: translateString,
    getLang: () => TARGET_LANG,
    apply: applyPageTranslation
  };
})();
