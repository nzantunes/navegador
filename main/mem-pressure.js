'use strict';

/**
 * Pressão de memória REAL (0-100): usa MemAvailable do kernel (inclui page cache recuperável
 * e arquivos mapeados como o modelo/.pplmem), em vez de apenas "free" — que dava falso alarme de 85-97%.
 */
const fs = require('fs');
const os = require('os');

function getMemPressurePct(fallback = 0) {
  try {
    const txt = fs.readFileSync('/proc/meminfo', 'utf8');
    const total = Number((txt.match(/MemTotal:\s+(\d+)/) || [])[1]);
    const avail = Number((txt.match(/MemAvailable:\s+(\d+)/) || [])[1]);
    if (total > 0 && avail >= 0) return Math.max(0, Math.min(100, Math.round(((total - avail) / total) * 100)));
  } catch (e) {}
  const t = os.totalmem();
  return t > 0 ? Math.round(((t - os.freemem()) / t) * 100) : fallback;
}

function getMemAvailableMb() {
  try {
    const txt = fs.readFileSync('/proc/meminfo', 'utf8');
    const avail = Number((txt.match(/MemAvailable:\s+(\d+)/) || [])[1]);
    if (avail >= 0) return Math.round(avail / 1024);
  } catch (e) {}
  return Math.round(os.freemem() / 1048576);
}

module.exports = { getMemPressurePct, getMemAvailableMb };
