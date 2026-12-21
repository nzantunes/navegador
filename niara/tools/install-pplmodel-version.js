#!/usr/bin/env node
'use strict';

/**
 * Instalador seguro e versionado de modelos .pplmodel para a Niara (Papaléguas IA).
 *
 * Funcionalidades:
 *  - Valida o cabeçalho binário (PPLM, versão, Q4_0/Q8_0, dimensões, vocabulário, tamanho mínimo)
 *  - Faz backup automático do papaleguas.pplmodel atual em niara/models/backups/
 *  - Instala o novo modelo de forma atômica (sem corromper se faltar energia)
 *  - Permite --rollback instantâneo para a versão anterior caso necessário
 *
 * Uso:
 *   node niara/tools/install-pplmodel-version.js --inspect caminho/modelo.pplmodel
 *   node niara/tools/install-pplmodel-version.js caminho/papaleguas_v2.pplmodel
 *   node niara/tools/install-pplmodel-version.js --rollback
 */

const fs = require('fs');
const path = require('path');

const NIARA_DIR = path.resolve(__dirname, '..');
const MODELS_DIR = fs.realpathSync(path.join(NIARA_DIR, 'models'));
const ACTIVE_MODEL = path.join(MODELS_DIR, 'papaleguas.pplmodel');
const BACKUPS_DIR = path.join(MODELS_DIR, 'backups');

const PPL_MAGIC = 0x4d4c5050; // "PPLM"
const QUANT_NAMES = { 0: 'F32', 1: 'Q8_0', 2: 'Q4_0', 3: 'Q8_4' };

function inspectPplModel(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Arquivo não encontrado: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (stat.size < 128) {
    throw new Error(`Arquivo muito pequeno (${stat.size} bytes)`);
  }
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(128);
  fs.readSync(fd, buf, 0, 128, 0);
  fs.closeSync(fd);

  const magic = buf.readUInt32LE(0);
  if (magic !== PPL_MAGIC) {
    throw new Error(`Cabeçalho inválido (magic=0x${magic.toString(16)}, esperado 0x${PPL_MAGIC.toString(16)})`);
  }

  const version = buf.readUInt32LE(4);
  const qtype = buf.readUInt32LE(8);
  const dim = buf.readUInt32LE(12);
  const hdim = buf.readUInt32LE(16);
  const nLayers = buf.readUInt32LE(20);
  const nHeads = buf.readUInt32LE(24);
  const nKvHeads = buf.readUInt32LE(28);
  const vocabSize = buf.readUInt32LE(32);
  const seqLen = buf.readUInt32LE(36);
  const bosId = buf.readUInt32LE(40);
  const eosId = buf.readUInt32LE(44);
  const ropeTheta = buf.readFloatLE(48);
  const rmsEps = buf.readFloatLE(52);
  const sharedCls = buf.readUInt32LE(56);
  const flags = buf.readUInt32LE(60);
  const vocabOff = Number(buf.readBigUInt64LE(64));
  const weightsOff = Number(buf.readBigUInt64LE(72));
  const name = buf.subarray(80, 112).toString('utf8').replace(/\0+$/, '');

  return {
    filePath,
    sizeBytes: stat.size,
    sizeMB: Number((stat.size / (1024 * 1024)).toFixed(1)),
    version,
    qtype,
    quantName: QUANT_NAMES[qtype] || `UNKNOWN(${qtype})`,
    dim,
    hdim,
    nLayers,
    nHeads,
    nKvHeads,
    vocabSize,
    seqLen,
    bosId,
    eosId,
    ropeTheta,
    rmsEps,
    sharedCls,
    flags,
    vocabOff,
    weightsOff,
    name
  };
}

function printInfo(info) {
  console.log('=== Inspeção .pplmodel ===');
  console.log(`Arquivo:      ${info.filePath}`);
  console.log(`Nome:         ${info.name}`);
  console.log(`Tamanho:      ${info.sizeMB} MB`);
  console.log(`Quantização:  ${info.quantName} (v${info.version})`);
  console.log(`Arquitetura:  dim=${info.dim}, hdim=${info.hdim}, layers=${info.nLayers}, heads=${info.nHeads}/${info.nKvHeads}`);
  console.log(`Vocabulário:  ${info.vocabSize} tokens | seq_len=${info.seqLen} | bos=${info.bosId} | eos=${info.eosId}`);
  console.log(`Flags:        ${info.flags} | shared_cls=${info.sharedCls} | rope_theta=${info.ropeTheta}`);
}

function rollback() {
  if (!fs.existsSync(BACKUPS_DIR)) {
    console.error('Nenhum backup encontrado em:', BACKUPS_DIR);
    process.exit(1);
  }
  const files = fs.readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.pplmodel'))
    .sort()
    .reverse();
  if (!files.length) {
    console.error('Nenhum backup .pplmodel disponível.');
    process.exit(1);
  }
  const latest = path.join(BACKUPS_DIR, files[0]);
  const info = inspectPplModel(latest);
  printInfo(info);

  const tmpDest = ACTIVE_MODEL + '.rollback.tmp';
  fs.copyFileSync(latest, tmpDest);
  fs.renameSync(tmpDest, ACTIVE_MODEL);
  console.log(`\n✅ Rollback concluído! Modelo restaurado de: ${latest}`);
  console.log('Reinicie o servidor Papaléguas para carregar o modelo restaurado.');
}

function install(newModelPath) {
  const absNew = path.resolve(process.cwd(), newModelPath);
  const info = inspectPplModel(absNew);
  printInfo(info);

  if (info.qtype !== 1 && info.qtype !== 2 && info.qtype !== 3) {
    throw new Error(`Quantização inesperada (${info.quantName}). Esperado Q4_0, Q8_0 ou Q8_4.`);
  }
  if (info.dim < 256 || info.nLayers < 4 || info.vocabSize < 1000) {
    throw new Error('Modelo parece ser um demo/inválido para produção.');
  }
  if (info.sizeMB < 5) {
    throw new Error(`Tamanho suspeito (${info.sizeMB} MB). Abortando por segurança.`);
  }

  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  if (fs.existsSync(ACTIVE_MODEL)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = path.join(BACKUPS_DIR, `papaleguas_backup_${stamp}.pplmodel`);
    console.log(`\nFazendo backup do modelo atual -> ${backupPath}`);
    fs.copyFileSync(ACTIVE_MODEL, backupPath);
  }

  const tmpDest = ACTIVE_MODEL + '.installing.tmp';
  console.log(`Instalando novo modelo -> ${ACTIVE_MODEL} ...`);
  fs.copyFileSync(absNew, tmpDest);
  fs.renameSync(tmpDest, ACTIVE_MODEL);

  console.log('\n✅ Novo papaleguas.pplmodel instalado com sucesso!');
  console.log('Próximo passo: reinicie o servidor para a Niara carregar a nova versão.');
  console.log('(Se quiser desfazer a qualquer momento: node niara/tools/install-pplmodel-version.js --rollback)');
}

function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    console.log('Uso:');
    console.log('  node niara/tools/install-pplmodel-version.js --inspect <arquivo.pplmodel>');
    console.log('  node niara/tools/install-pplmodel-version.js <novo_modelo.pplmodel>');
    console.log('  node niara/tools/install-pplmodel-version.js --rollback');
    return;
  }

  try {
    if (args[0] === '--inspect' && args[1]) {
      printInfo(inspectPplModel(path.resolve(process.cwd(), args[1])));
      return;
    }
    if (args[0] === '--rollback') {
      rollback();
      return;
    }
    install(args[0]);
  } catch (err) {
    console.error('❌ Erro:', err.message);
    process.exit(1);
  }
}

main();
