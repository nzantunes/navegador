# 🤖 Relatório de Melhorias Autônomas do Antigravity

*Gerado automaticamente em: 20/11/2026, 20:47:37*

## 📊 Resumo Executivo
- **Arquivos Analisados:** 66
- **Linhas de Código:** 87890
- **Oportunidades de Performance:** 118
- **Sugestões de Resiliência/Segurança:** 21
- **Sintaxe Íntegra:** ✅ Sim (100%)

## 📋 Detalhamento das Melhorias

### 1. [MÉDIA] src/auto-update.js:95
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/session-info?_pl_upd=' + Date.now(), { cache: 'no-store' })
```

### 2. [MÉDIA] src/index.html:846
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/auto-install-app?os=' + encodeURIComponent(osTarget), { method: 'POST' })
```

### 3. [BAIXA] src/musica.js:1
- **Categoria:** Arquitetura
- **Problema:** Arquivo com 6852 linhas ultrapassa o limite de modularidade recomendado.
- **Ação Recomendada:** Extrair módulos de rotas e utilitários para pastas dedicadas (ex: main/routes/ ou src/modules/).
```javascript
// Polyfill de fetch para ambiente local Electron (file://) rotear requisições /api/ para http://localhost:8080
```

### 4. [MÉDIA] src/musica.js:2480
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
doc.body.innerHTML = '<img id="pip-cover" alt="Capa" src="papaleguas_logo.png">'
```

### 5. [MÉDIA] src/musica.js:3892
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="${pl.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" style="width:38px;height:38px;border-radius:6px;object-fit:cover;flex-shrink:0;" alt="" />
```

### 6. [MÉDIA] src/musica.js:4024
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img class="sp-fav-thumb" src="${item.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" alt="" />
```

### 7. [MÉDIA] src/musica.js:4840
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img class="sp-related-thumb" src="${track.cover || 'papaleguas_logo.png'}" onerror="this.src='papaleguas_logo.png';" alt="" />
```

### 8. [MÉDIA] src/musica.js:5389
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="${coverSrc}" onerror="this.src='papaleguas_logo.png';" alt="" />
```

### 9. [BAIXA] src/newtab.html:1
- **Categoria:** Arquitetura
- **Problema:** Arquivo com 10009 linhas ultrapassa o limite de modularidade recomendado.
- **Ação Recomendada:** Extrair módulos de rotas e utilitários para pastas dedicadas (ex: main/routes/ ou src/modules/).
```javascript
<!DOCTYPE html>
```

### 10. [MÉDIA] src/newtab.html:4559
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="icon-192.png" alt="Papaléguas" style="width:16px;height:16px;border-radius:4px;object-fit:cover;vertical-align:middle;margin-right:5px;box-shadow:0 0 6px rgba(56,189,248,0.5);" onerror="this.onerror=null;this.src='papaleguas_icon.png';" />
```

### 11. [MÉDIA] src/newtab.html:5908
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch(`/api/youtube-liked-feed?country=${encodeURIComponent(countryParam)}${manualFlag}&deviceId=${encodeURIComponent(currentDeviceId)}`, {
```

### 12. [MÉDIA] src/newtab.html:6049
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
? fetch(`/api/youtube-recent?q=${encodeURIComponent(relatedKw)}&time=hour&country=${encodeURIComponent(countryParam)}${manualFlag}&includeLiked=0&_t=${Date.now()}`, {
```

### 13. [MÉDIA] src/newtab.html:6334
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(t));
```

### 14. [MÉDIA] src/newtab.html:7257
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/youtube-oembed?v=' + encodeURIComponent(targetId))
```

### 15. [MÉDIA] src/newtab.html:8416
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch(`/api/youtube-recent?q=${encodeURIComponent(searchQuery)}&time=${encodeURIComponent(activeTime)}&country=${encodeURIComponent(countryParam)}${manualParam}${detectedClientDeviceIp ? `&deviceIp=${encodeURIComponent(detectedClientDeviceIp)}` : ''}&_t=${timestamp}`, {
```

### 16. [MÉDIA] src/newtab.html:9614
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/youtube-oembed?v=' + encodeURIComponent(bootV))
```

### 17. [BAIXA] src/renderer.js:1
- **Categoria:** Arquitetura
- **Problema:** Arquivo com 9156 linhas ultrapassa o limite de modularidade recomendado.
- **Ação Recomendada:** Extrair módulos de rotas e utilitários para pastas dedicadas (ex: main/routes/ ou src/modules/).
```javascript
// Blindagem anti-recursão: o shell do navegador (renderer.js) NUNCA deve rodar dentro de um iframe
```

### 18. [MÉDIA] src/renderer.js:354
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('https://api4.ipify.org?format=json', { cache: 'no-store' })
```

### 19. [MÉDIA] src/renderer.js:934
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/os-detect')
```

### 20. [MÉDIA] src/renderer.js:1462
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="icon-192.png" alt="Papaléguas" width="18" height="18" decoding="async" style="width: 18px; height: 18px; object-fit: contain;" />
```

### 21. [BAIXA] src/styles.css:1
- **Categoria:** Arquitetura
- **Problema:** Arquivo com 6550 linhas ultrapassa o limite de modularidade recomendado.
- **Ação Recomendada:** Extrair módulos de rotas e utilitários para pastas dedicadas (ex: main/routes/ ou src/modules/).
```javascript
:root {
```

### 22. [MÉDIA] src/sw.js:228
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
const netPromise = fetch(withAntiWarningHeaders(event.request)).then((resp) => {
```

### 23. [MÉDIA] src/sw.js:273
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch(withAntiWarningHeaders(event.request))
```

### 24. [MÉDIA] src/sw.js:301
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
const fetchPromise = fetch(withAntiWarningHeaders(event.request)).then((networkResp) => {
```

### 25. [MÉDIA] src/yt-pip.html:96
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img class="pip-thumb" id="pip-thumb" alt="Miniatura do vídeo">
```

### 26. [ALTA] main/ai-client.js:17
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const raw = fs.readFileSync(filePath, 'utf8').trim...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const raw = fs.readFileSync(filePath, 'utf8').trim();
```

### 27. [ALTA] main/ai-client.js:38
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.readFileSync(filePath, 'utf8').split(/\r?\n/).f...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.readFileSync(filePath, 'utf8').split(/\r?\n/).forEach((line) => {
```

### 28. [ALTA] main/bot-commander.js:70
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const raw = fs.readFileSync(CONFIG_FILE, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
```

### 29. [ALTA] main/bot-commander.js:96
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(CONFIG_FILE, JSON.stringify(dataT...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(CONFIG_FILE, JSON.stringify(dataToSave, null, 2), 'utf8');
```

### 30. [ALTA] main/cast-manager.js:56
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const lines = fs.readFileSync('/proc/net/arp', 'ut...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const lines = fs.readFileSync('/proc/net/arp', 'utf8').split('\n').slice(1);
```

### 31. [ALTA] main/code-runner.js:36
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(tempFilePath, code, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(tempFilePath, code, 'utf8');
```

### 32. [ALTA] main/code-runner.js:40
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(tempFilePath, code, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(tempFilePath, code, 'utf8');
```

### 33. [ALTA] main/downloads-db.js:150
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const parsed = JSON.parse(fs.readFileSync(FALLBACK...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const parsed = JSON.parse(fs.readFileSync(FALLBACK_JSON_PATH, 'utf8'));
```

### 34. [ALTA] main/downloads-db.js:160
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(FALLBACK_JSON_PATH, JSON.stringif...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(FALLBACK_JSON_PATH, JSON.stringify(list.slice(-2000), null, 2), 'utf8');
```

### 35. [MÉDIA] main/ipcam-search.js:346
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
const cardRe = /<a[^>]*href="\/en\/view\/(\d+)\/"[^>]*title="([^"]*)"[^>]*>[\s\S]*?<img[^>]*src="(https?:\/\/\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?[^"]*)"[^>]*>/gi;
```

### 36. [ALTA] main/logger.js:51
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (try { fs.appendFileSync(file, redact(line) + '\n')...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
try { fs.appendFileSync(file, redact(line) + '\n'); } catch (e) { /* sem disco: só console */ }
```

### 37. [ALTA] main/main.js:1786
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(target, bytes);...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(target, bytes);
```

### 38. [ALTA] main/main.js:1797
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(coverTarget, coverBytes);...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(coverTarget, coverBytes);
```

### 39. [ALTA] main/main.js:1809
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(playlistCoverTarget, coverBytes);...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(playlistCoverTarget, coverBytes);
```

### 40. [ALTA] main/main.js:1839
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(path.join(dir, 'cover.jpg'), cove...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(path.join(dir, 'cover.jpg'), coverBytes);
```

### 41. [ALTA] main/main.js:1850
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(path.join(dir, 'playlist.json'), ...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(path.join(dir, 'playlist.json'), JSON.stringify(manifest, null, 2));
```

### 42. [ALTA] main/main.js:1861
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(path.join(dir, 'cover.jpg'), byte...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(path.join(dir, 'cover.jpg'), bytes);
```

### 43. [ALTA] main/main.js:1864
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 44. [ALTA] main/main.js:1867
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(mani...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
```

### 45. [ALTA] main/main.js:1897
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(path.j...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'playlist.json'), 'utf8'));
```

### 46. [ALTA] main/main.js:1906
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const b64 = fs.readFileSync(coverPath).toString('b...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const b64 = fs.readFileSync(coverPath).toString('base64');
```

### 47. [ALTA] main/main.js:1914
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const b64 = fs.readFileSync(trackCoverPath).toStri...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const b64 = fs.readFileSync(trackCoverPath).toString('base64');
```

### 48. [ALTA] main/main.js:1960
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (cover = `data:${mime};base64,${fs.readFileSync(img...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
cover = `data:${mime};base64,${fs.readFileSync(imgPath).toString('base64')}`;
```

### 49. [ALTA] main/main.js:2009
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 50. [ALTA] main/main.js:2013
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (plCover = `data:${mime};base64,${fs.readFileSync(p...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
plCover = `data:${mime};base64,${fs.readFileSync(playlistCoverTarget).toString('base64')}`;
```

### 51. [ALTA] main/main.js:2024
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (cover = `data:${mime};base64,${fs.readFileSync(tra...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
cover = `data:${mime};base64,${fs.readFileSync(trackCoverPath).toString('base64')}`;
```

### 52. [ALTA] main/main.js:2053
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (plCover = `data:${mime};base64,${fs.readFileSync(i...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
plCover = `data:${mime};base64,${fs.readFileSync(imgPath).toString('base64')}`;
```

### 53. [ALTA] main/main.js:2099
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (data: fs.readFileSync(target)...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
data: fs.readFileSync(target)
```

### 54. [ALTA] main/main.js:2108
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (data: fs.readFileSync(target)...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
data: fs.readFileSync(target)
```

### 55. [ALTA] main/main.js:2149
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (trCover = `data:image/jpeg;base64,${fs.readFileSyn...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
trCover = `data:image/jpeg;base64,${fs.readFileSync(candCover).toString('base64')}`;
```

### 56. [ALTA] main/main.js:2151
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (trCover = `data:image/jpeg;base64,${fs.readFileSyn...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
trCover = `data:image/jpeg;base64,${fs.readFileSync(candAlbum).toString('base64')}`;
```

### 57. [ALTA] main/main.js:2193
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 58. [ALTA] main/main.js:2198
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (plCover = `data:${mime};base64,${fs.readFileSync(c...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
plCover = `data:${mime};base64,${fs.readFileSync(cPath).toString('base64')}`;
```

### 59. [ALTA] main/main.js:2210
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (trCover = `data:${mime};base64,${fs.readFileSync(c...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
trCover = `data:${mime};base64,${fs.readFileSync(cTarget).toString('base64')}`;
```

### 60. [ALTA] main/main.js:2265
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(mani...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
```

### 61. [ALTA] main/main.js:2293
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(path.join(can...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(path.join(candidateDir, 'playlist.json'), 'utf8'));
```

### 62. [ALTA] main/main.js:2353
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 63. [ALTA] main/main.js:2360
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(mani...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
```

### 64. [ALTA] main/main.js:2414
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 65. [ALTA] main/main.js:2418
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(m, n...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
```

### 66. [ALTA] main/main.js:2448
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 67. [ALTA] main/main.js:2455
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(mani...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
```

### 68. [ALTA] main/main.js:2528
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const parsed = JSON.parse(fs.readFileSync(file, 'u...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
```

### 69. [ALTA] main/main.js:2580
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(savedBookmarksFile(), JSON.string...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(savedBookmarksFile(), JSON.stringify(bookmarks), 'utf8');
```

### 70. [ALTA] main/python-runner.js:368
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(path.join(templatesDir, 'index.ht...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(path.join(templatesDir, 'index.html'), defaultIndexHtml, 'utf8');
```

### 71. [ALTA] main/python-runner.js:424
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(scriptPath, cleanCode, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(scriptPath, cleanCode, 'utf8');
```

### 72. [ALTA] main/python-runner.js:554
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(scriptPath, cleanCode, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(scriptPath, cleanCode, 'utf8');
```

### 73. [ALTA] main/python-runner.js:575
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (plotBase64 = 'data:image/png;base64,' + fs.readFil...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
plotBase64 = 'data:image/png;base64,' + fs.readFileSync(plotPath).toString('base64');
```

### 74. [ALTA] main/routes/curator.js:145
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const parsed = JSON.parse(fs.readFileSync(file, 'u...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
```

### 75. [ALTA] main/routes/curator.js:199
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(fd, dataStr, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(fd, dataStr, 'utf8');
```

### 76. [MÉDIA] main/routes/curator.js:1570
- **Categoria:** Localização & Feed
- **Problema:** Possível país estático "BR" fixado no código.
- **Ação Recomendada:** Garantir uso de detecção por IP ou getEffectiveCountryParam() para suporte internacional.
```javascript
res.end(JSON.stringify({ success: false, country: 'BR', name: 'Brasil', flag: '🇧🇷', torActive: false }));
```

### 77. [MÉDIA] main/routes/ipcam-live.js:161
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img id="camLiveImg" alt="Streaming Ao Vivo" />
```

### 78. [ALTA] main/routes/seo-feeds.js:53
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(manifestPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(manifestPath, 'utf8'));
```

### 79. [ALTA] main/routes/seo-feeds.js:84
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(swPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(swPath, 'utf8'));
```

### 80. [ALTA] main/routes/seo-feeds.js:99
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(adsTxtPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(adsTxtPath, 'utf8'));
```

### 81. [ALTA] main/routes/seo-feeds.js:140
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(robotsPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(robotsPath, 'utf8'));
```

### 82. [ALTA] main/routes/seo-feeds.js:156
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(llmsPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(llmsPath, 'utf8'));
```

### 83. [ALTA] main/security/request-guard.js:94
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const existing = fs.readFileSync(secretFile, 'utf8...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const existing = fs.readFileSync(secretFile, 'utf8').trim();
```

### 84. [ALTA] main/security/request-guard.js:100
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(secretFile, secret, { mode: 0o600...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(secretFile, secret, { mode: 0o600 });
```

### 85. [BAIXA] main/server.js:1
- **Categoria:** Arquitetura
- **Problema:** Arquivo com 24321 linhas ultrapassa o limite de modularidade recomendado.
- **Ação Recomendada:** Extrair módulos de rotas e utilitários para pastas dedicadas (ex: main/routes/ ou src/modules/).
```javascript
require('./log-redact').installLogRedaction();
```

### 86. [ALTA] main/server.js:245
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const b64 = fs.readFileSync(qrImgPath).toString('b...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const b64 = fs.readFileSync(qrImgPath).toString('base64');
```

### 87. [MÉDIA] main/server.js:438
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="${BINANCE_PAY_QR_DATA_URI || '/binance_pay_qr.jpg'}" alt="Escaneie com Binance App para pagar 5 USDT" />
```

### 88. [ALTA] main/server.js:472
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const txt = fs.readFileSync(swPath, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const txt = fs.readFileSync(swPath, 'utf8');
```

### 89. [MÉDIA] main/server.js:689
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="${cleanImg}" alt="${cleanTitle}" class="thumb">
```

### 90. [MÉDIA] main/server.js:2635
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/media/download-status?jobId=' + encodeURIComponent(jobId))
```

### 91. [ALTA] main/server.js:3782
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const raw = fs.readFileSync(path.join(__dirname, '...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const raw = fs.readFileSync(path.join(__dirname, '../gupifilm_movies.json'), 'utf8');
```

### 92. [MÉDIA] main/server.js:5823
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
const imgs = body.match(/<img\b[^>]*>/gi) || [];
```

### 93. [MÉDIA] main/server.js:5840
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
const imgs = body.match(/<img\b[^>]*>/gi) || [];
```

### 94. [ALTA] main/server.js:7516
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (info = JSON.parse(fs.readFileSync(infoPath, 'utf8'...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
```

### 95. [ALTA] main/server.js:12483
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const arr = JSON.parse(fs.readFileSync(DELETED_PLA...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const arr = JSON.parse(fs.readFileSync(DELETED_PLAYLISTS_FILE, 'utf8'));
```

### 96. [ALTA] main/server.js:12498
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(DELETED_PLAYLISTS_FILE, JSON.stri...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(DELETED_PLAYLISTS_FILE, JSON.stringify(Array.from(set)), 'utf8');
```

### 97. [ALTA] main/server.js:12508
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(DELETED_PLAYLISTS_FILE, JSON.stri...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(DELETED_PLAYLISTS_FILE, JSON.stringify(Array.from(set)), 'utf8');
```

### 98. [ALTA] main/server.js:12557
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const mf = JSON.parse(fs.readFileSync(manifestPath...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 99. [ALTA] main/server.js:12636
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 100. [ALTA] main/server.js:12666
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 101. [ALTA] main/server.js:12778
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 102. [ALTA] main/server.js:12856
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (try { manifest = JSON.parse(fs.readFileSync(manife...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) { swallowed(e, 'server:top@10355'); }
```

### 103. [ALTA] main/server.js:12862
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(mani...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
```

### 104. [ALTA] main/server.js:12924
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const mf = JSON.parse(fs.readFileSync(path.join(re...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const mf = JSON.parse(fs.readFileSync(path.join(resolvedRoot, ent.name, 'playlist.json'), 'utf8'));
```

### 105. [ALTA] main/server.js:12991
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 106. [ALTA] main/server.js:12997
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(m, n...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
```

### 107. [ALTA] main/server.js:13047
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 108. [ALTA] main/server.js:13050
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(m, n...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
```

### 109. [ALTA] main/server.js:13080
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 110. [ALTA] main/server.js:13086
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(manifestPath, JSON.stringify(m, n...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
```

### 111. [ALTA] main/server.js:13183
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const m = JSON.parse(fs.readFileSync(manifestPath,...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
```

### 112. [ALTA] main/server.js:13356
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (if (fs.existsSync(stPath)) agentStatus = JSON.pars...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
if (fs.existsSync(stPath)) agentStatus = JSON.parse(fs.readFileSync(stPath, 'utf8'));
```

### 113. [ALTA] main/server.js:13463
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const source = fs.existsSync(filePath) ? fs.readFi...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const source = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
```

### 114. [ALTA] main/server.js:13504
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const prevSource = fs.existsSync(modPath) ? fs.rea...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const prevSource = fs.existsSync(modPath) ? fs.readFileSync(modPath, 'utf8') : null;
```

### 115. [ALTA] main/server.js:13505
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(modPath, source, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(modPath, source, 'utf8');
```

### 116. [ALTA] main/server.js:13509
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(modPath, prevSource, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(modPath, prevSource, 'utf8');
```

### 117. [ALTA] main/server.js:14126
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(launcherPath, launcherContent, { ...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(launcherPath, launcherContent, { mode: 0o755 });
```

### 118. [ALTA] main/server.js:14143
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(menuDesktopFile, desktopEntry, { ...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(menuDesktopFile, desktopEntry, { mode: 0o755 });
```

### 119. [ALTA] main/server.js:14150
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(deskFile, desktopEntry, { mode: 0...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(deskFile, desktopEntry, { mode: 0o755 });
```

### 120. [ALTA] main/server.js:14309
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (iconBase64 = fs.readFileSync(iconPath).toString('b...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
iconBase64 = fs.readFileSync(iconPath).toString('base64');
```

### 121. [MÉDIA] main/server.js:14382
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="${escapeHtml(appOrigin)}/icon-192.png" width="88" height="88" style="border-radius:20px;box-shadow:0 8px 24px rgba(0,240,255,0.35);" alt="Papaléguas">
```

### 122. [MÉDIA] main/server.js:14562
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/python/servers')
```

### 123. [MÉDIA] main/server.js:16042
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img class="wiki-thumb-img" src="${escapeHtml(wikiData.thumbnail)}" alt="${escapeHtml(wikiData.title)}" />
```

### 124. [MÉDIA] main/server.js:18287
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img id="lightboxImg" class="image-lightbox-img" src="" alt="Ampliação da imagem" onclick="openLightboxTargetPage()" title="Clique para acessar o site desta imagem no Papaléguas" style="cursor:pointer;" />
```

### 125. [MÉDIA] main/server.js:19872
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/search-answer?q=' + encodeURIComponent(currentQuery) + '&clientId=' + encodeURIComponent(suggestClientId))
```

### 126. [MÉDIA] main/server.js:19958
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/search-picks?q=' + encodeURIComponent(currentQuery) + '&clientId=' + encodeURIComponent(suggestClientId))
```

### 127. [MÉDIA] main/server.js:19984
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/search-chat?clientId=' + encodeURIComponent(suggestClientId), {
```

### 128. [MÉDIA] main/server.js:20310
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
const reqPromise = fetch('/api/url-suggest?q=' + encodeURIComponent(currentQuery) + '&page=' + targetPage + '&filter=' + encodeURIComponent(activeMode) + '&clientId=' + encodeURIComponent(suggestClientId))
```

### 129. [MÉDIA] main/server.js:20955
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
'<img id="liveIpCamImg" src="' + proxyFrameUrl() + '" alt="Stream IP" style="max-width:100%;max-height:65vh;display:block;margin:0 auto;" />' +
```

### 130. [MÉDIA] main/server.js:20996
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/reader?url=' + encodeURIComponent(url) + '&clientId=' + encodeURIComponent(suggestClientId))
```

### 131. [ALTA] main/server.js:21202
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(adminHtmlPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(adminHtmlPath, 'utf8'));
```

### 132. [MÉDIA] main/server.js:22277
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img src="/icon-192.png?v=4" alt="Papaléguas" style="width:32px;height:32px;border-radius:50%;object-fit:cover;box-shadow:0 0 10px rgba(245,158,11,0.5);" />
```

### 133. [MÉDIA] main/server.js:22755
- **Categoria:** Resiliência
- **Problema:** Chamada fetch() sem tratamento de erro (.catch).
- **Ação Recomendada:** Adicionar .catch(() => {}) ou envelopar em bloco try/catch para evitar falha silenciosa.
```javascript
fetch('/api/country-detect', { cache: 'no-store' })
```

### 134. [ALTA] main/server.js:24293
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (if (fs.existsSync(tunnelLog)) fs.writeFileSync(tun...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
if (fs.existsSync(tunnelLog)) fs.writeFileSync(tunnelLog, '', 'utf8');
```

### 135. [ALTA] main/site-agent.js:67
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const parsed = JSON.parse(fs.readFileSync(FEEDBACK...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const parsed = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
```

### 136. [ALTA] main/telegram-bot.js:28
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const saved = JSON.parse(fs.readFileSync(CONFIG_PA...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
```

### 137. [ALTA] main/tor-manager.js:50
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(this.torrcPath, conf, { mode: 0o6...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(this.torrcPath, conf, { mode: 0o600 });
```

### 138. [ALTA] main/routes/curator.js:145
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (const parsed = JSON.parse(fs.readFileSync(file, 'u...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
```

### 139. [ALTA] main/routes/curator.js:199
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (fs.writeFileSync(fd, dataStr, 'utf8');...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
fs.writeFileSync(fd, dataStr, 'utf8');
```

### 140. [MÉDIA] main/routes/curator.js:1570
- **Categoria:** Localização & Feed
- **Problema:** Possível país estático "BR" fixado no código.
- **Ação Recomendada:** Garantir uso de detecção por IP ou getEffectiveCountryParam() para suporte internacional.
```javascript
res.end(JSON.stringify({ success: false, country: 'BR', name: 'Brasil', flag: '🇧🇷', torActive: false }));
```

### 141. [MÉDIA] main/routes/ipcam-live.js:161
- **Categoria:** Mobile & Carregamento
- **Problema:** Elemento <img> sem atributo loading="lazy".
- **Ação Recomendada:** Adicionar loading="lazy" e decoding="async" para economizar 4G e acelerar o FCP no celular.
```javascript
<img id="camLiveImg" alt="Streaming Ao Vivo" />
```

### 142. [ALTA] main/routes/seo-feeds.js:53
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(manifestPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(manifestPath, 'utf8'));
```

### 143. [ALTA] main/routes/seo-feeds.js:84
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(swPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(swPath, 'utf8'));
```

### 144. [ALTA] main/routes/seo-feeds.js:99
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(adsTxtPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(adsTxtPath, 'utf8'));
```

### 145. [ALTA] main/routes/seo-feeds.js:140
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(robotsPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(robotsPath, 'utf8'));
```

### 146. [ALTA] main/routes/seo-feeds.js:156
- **Categoria:** Performance
- **Problema:** Chamada síncrona de I/O em tempo de execução (res.end(fs.readFileSync(llmsPath, 'utf8'));...).
- **Ação Recomendada:** Substituir por fs.promises ou streams assíncronas para não travar o event loop do Node.js.
```javascript
res.end(fs.readFileSync(llmsPath, 'utf8'));
```

