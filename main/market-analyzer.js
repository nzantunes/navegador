'use strict';

// =========================================================================
// PAPALÉGUAS — MOTOR DE ANÁLISE DO MERCADO FINANCEIRO (TEMPO REAL + PPL)
// =========================================================================
// Busca cotações e candles OHLC reais (Binance, AwesomeAPI, Yahoo Finance),
// calcula RSI(14), SMA(7/21), ATR(14), Pivot Points, faixas técnicas de
// compra/venda, stop-loss e relação risco/retorno usando market_engine.ppl.node.

const https = require('https');
const { createLruCache } = require('./lru-cache');
const { swallowed } = require('./logger');

let pplRuntime = null;
try { pplRuntime = require('../papaleguas-lang/runtime'); } catch (e) {}

function getMarketEnginePpl() {
  try { return pplRuntime ? pplRuntime.loadNativeModule('market_engine') : null; } catch (e) { return null; }
}

const analysisCache = createLruCache({ maxEntries: 160, ttlMs: 90 * 1000 });
const staleAnalysisCache = createLruCache({ maxEntries: 160, ttlMs: 15 * 60 * 1000 });
const dynamicSymbolCache = createLruCache({ maxEntries: 300, ttlMs: 30 * 60 * 1000 });
const inFlightAssets = new Map();
const inFlightDynamic = new Map();
const usdBrlCache = { rate: 0, ts: 0 };
let usdBrlInFlight = null;

// Catálogo multi-ativo com sinônimos e erros comuns de digitação em português
const ASSET_CATALOG = [
  // Criptomoedas (Binance + fallback Yahoo)
  { id: 'BTC', name: 'Bitcoin (BTC)', kind: 'crypto', currency: 'USD', binance: 'BTCUSDT', yahoo: 'BTC-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/BTC_USDT', aliases: ['bitcoin', 'bitcon', 'biticoin', 'btc', 'btcusd', 'btcbrl', 'btc/usd', 'btc/brl'] },
  { id: 'ETH', name: 'Ethereum (ETH)', kind: 'crypto', currency: 'USD', binance: 'ETHUSDT', yahoo: 'ETH-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/ETH_USDT', aliases: ['ethereum', 'eterium', 'ether', 'eth', 'ethusd', 'ethbrl'] },
  { id: 'SOL', name: 'Solana (SOL)', kind: 'crypto', currency: 'USD', binance: 'SOLUSDT', yahoo: 'SOL-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/SOL_USDT', aliases: ['solana', 'solusdt', 'sol/usd', 'sol/usdt', 'cripto sol'] },
  { id: 'BNB', name: 'BNB (Binance Coin)', kind: 'crypto', currency: 'USD', binance: 'BNBUSDT', yahoo: 'BNB-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/BNB_USDT', aliases: ['bnb', 'binance coin'] },
  { id: 'XRP', name: 'XRP (Ripple)', kind: 'crypto', currency: 'USD', binance: 'XRPUSDT', yahoo: 'XRP-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/XRP_USDT', aliases: ['xrp', 'ripple'] },
  { id: 'ADA', name: 'Cardano (ADA)', kind: 'crypto', currency: 'USD', binance: 'ADAUSDT', yahoo: 'ADA-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/ADA_USDT', aliases: ['cardano', 'adausdt'] },
  { id: 'DOGE', name: 'Dogecoin (DOGE)', kind: 'crypto', currency: 'USD', binance: 'DOGEUSDT', yahoo: 'DOGE-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/DOGE_USDT', aliases: ['dogecoin', 'doge'] },
  { id: 'LTC', name: 'Litecoin (LTC)', kind: 'crypto', currency: 'USD', binance: 'LTCUSDT', yahoo: 'LTC-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/LTC_USDT', aliases: ['litecoin', 'ltc'] },
  { id: 'AVAX', name: 'Avalanche (AVAX)', kind: 'crypto', currency: 'USD', binance: 'AVAXUSDT', yahoo: 'AVAX-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/AVAX_USDT', aliases: ['avalanche', 'avax'] },
  { id: 'LINK', name: 'Chainlink (LINK)', kind: 'crypto', currency: 'USD', binance: 'LINKUSDT', yahoo: 'LINK-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/LINK_USDT', aliases: ['chainlink', 'linkusdt'] },
  { id: 'DOT', name: 'Polkadot (DOT)', kind: 'crypto', currency: 'USD', binance: 'DOTUSDT', yahoo: 'DOT-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/DOT_USDT', aliases: ['polkadot'] },
  { id: 'POL', name: 'Polygon (POL/MATIC)', kind: 'crypto', currency: 'USD', binance: 'POLUSDT', yahoo: 'POL-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/POL_USDT', aliases: ['polygon', 'matic'] },
  { id: 'TRX', name: 'TRON (TRX)', kind: 'crypto', currency: 'USD', binance: 'TRXUSDT', yahoo: 'TRX-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/TRX_USDT', aliases: ['tron', 'trx'] },
  { id: 'SHIB', name: 'Shiba Inu (SHIB)', kind: 'crypto', currency: 'USD', binance: 'SHIBUSDT', yahoo: 'SHIB-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/SHIB_USDT', aliases: ['shiba', 'shib'] },
  { id: 'SUI', name: 'Sui (SUI)', kind: 'crypto', currency: 'USD', binance: 'SUIUSDT', yahoo: 'SUI20947-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/SUI_USDT', aliases: ['suiusdt', 'cripto sui'] },
  { id: 'PEPE', name: 'Pepe (PEPE)', kind: 'crypto', currency: 'USD', binance: 'PEPEUSDT', yahoo: 'PEPE24478-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/PEPE_USDT', aliases: ['pepe', 'pepecoin'] },
  { id: 'TON', name: 'Toncoin (TON)', kind: 'crypto', currency: 'USD', binance: 'TONUSDT', yahoo: 'TON11419-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/TON_USDT', aliases: ['toncoin', 'tonusdt'] },
  { id: 'BONK', name: 'Bonk (BONK)', kind: 'crypto', currency: 'USD', binance: 'BONKUSDT', yahoo: 'BONK-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/BONK_USDT', aliases: ['bonk'] },
  { id: 'FLOKI', name: 'Floki (FLOKI)', kind: 'crypto', currency: 'USD', binance: 'FLOKIUSDT', yahoo: 'FLOKI-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/FLOKI_USDT', aliases: ['floki'] },
  { id: 'AAVE', name: 'Aave (AAVE)', kind: 'crypto', currency: 'USD', binance: 'AAVEUSDT', yahoo: 'AAVE-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/AAVE_USDT', aliases: ['aave'] },
  { id: 'UNI', name: 'Uniswap (UNI)', kind: 'crypto', currency: 'USD', binance: 'UNIUSDT', yahoo: 'UNI7083-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/UNI_USDT', aliases: ['uniswap'] },
  { id: 'NEAR', name: 'NEAR Protocol (NEAR)', kind: 'crypto', currency: 'USD', binance: 'NEARUSDT', yahoo: 'NEAR-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/NEAR_USDT', aliases: ['near protocol', 'nearusdt'] },
  { id: 'ARB', name: 'Arbitrum (ARB)', kind: 'crypto', currency: 'USD', binance: 'ARBUSDT', yahoo: 'ARB11841-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/ARB_USDT', aliases: ['arbitrum'] },
  { id: 'ATOM', name: 'Cosmos (ATOM)', kind: 'crypto', currency: 'USD', binance: 'ATOMUSDT', yahoo: 'ATOM-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/ATOM_USDT', aliases: ['cosmos', 'atomusdt'] },
  { id: 'XLM', name: 'Stellar (XLM)', kind: 'crypto', currency: 'USD', binance: 'XLMUSDT', yahoo: 'XLM-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/XLM_USDT', aliases: ['stellar', 'xlm'] },
  { id: 'BCH', name: 'Bitcoin Cash (BCH)', kind: 'crypto', currency: 'USD', binance: 'BCHUSDT', yahoo: 'BCH-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/BCH_USDT', aliases: ['bitcoin cash', 'bch'] },
  { id: 'HBAR', name: 'Hedera (HBAR)', kind: 'crypto', currency: 'USD', binance: 'HBARUSDT', yahoo: 'HBAR-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/HBAR_USDT', aliases: ['hedera', 'hbar'] },
  { id: 'APT', name: 'Aptos (APT)', kind: 'crypto', currency: 'USD', binance: 'APTUSDT', yahoo: 'APT21794-USD', sourceUrl: 'https://www.binance.com/pt-BR/trade/APT_USDT', aliases: ['aptos'] },

  // Moedas / Forex (AwesomeAPI + fallback Yahoo)
  { id: 'USD-BRL', name: 'Dólar Comercial (USD/BRL)', kind: 'forex', currency: 'BRL', awesome: 'USD-BRL', yahoo: 'BRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/USD-BRL/30', aliases: ['dolar', 'usd/brl', 'usdbrl', 'dolar comercial', 'dolar americano', 'usd'] },
  { id: 'EUR-BRL', name: 'Euro (EUR/BRL)', kind: 'forex', currency: 'BRL', awesome: 'EUR-BRL', yahoo: 'EURBRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/EUR-BRL/30', aliases: ['euro', 'eur/brl', 'eurbrl', 'eur'] },
  { id: 'GBP-BRL', name: 'Libra Esterlina (GBP/BRL)', kind: 'forex', currency: 'BRL', awesome: 'GBP-BRL', yahoo: 'GBPBRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/GBP-BRL/30', aliases: ['libra', 'gbp/brl', 'gbpbrl', 'gbp'] },
  { id: 'JPY-BRL', name: 'Iene Japonês (JPY/BRL)', kind: 'forex', currency: 'BRL', awesome: 'JPY-BRL', yahoo: 'JPYBRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/JPY-BRL/30', aliases: ['iene', 'jpy/brl', 'jpy'] },
  { id: 'CHF-BRL', name: 'Franco Suíço (CHF/BRL)', kind: 'forex', currency: 'BRL', awesome: 'CHF-BRL', yahoo: 'CHFBRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/CHF-BRL/30', aliases: ['franco suico', 'chf'] },
  { id: 'CAD-BRL', name: 'Dólar Canadense (CAD/BRL)', kind: 'forex', currency: 'BRL', awesome: 'CAD-BRL', yahoo: 'CADBRL=X', sourceUrl: 'https://economia.awesomeapi.com.br/json/daily/CAD-BRL/30', aliases: ['dolar canadense', 'cad'] },

  // Índices & Commodities (Yahoo Finance)
  { id: 'IBOV', name: 'Ibovespa (IBOV)', kind: 'index', currency: 'PTS', yahoo: '^BVSP', sourceUrl: 'https://finance.yahoo.com/quote/%5EBVSP/', aliases: ['ibovespa', 'ibov', 'bolsa brasileira'] },
  { id: 'SP500', name: 'S&P 500', kind: 'index', currency: 'PTS', yahoo: '^GSPC', sourceUrl: 'https://finance.yahoo.com/quote/%5EGSPC/', aliases: ['sp500', 's&p 500', 's&p500'] },
  { id: 'NASDAQ', name: 'Nasdaq Composite', kind: 'index', currency: 'PTS', yahoo: '^IXIC', sourceUrl: 'https://finance.yahoo.com/quote/%5EIXIC/', aliases: ['nasdaq'] },
  { id: 'DOW', name: 'Dow Jones', kind: 'index', currency: 'PTS', yahoo: '^DJI', sourceUrl: 'https://finance.yahoo.com/quote/%5EDJI/', aliases: ['dow jones'] },
  { id: 'GOLD', name: 'Ouro (XAU/USD)', kind: 'commodity', currency: 'USD', yahoo: 'GC=F', sourceUrl: 'https://finance.yahoo.com/quote/GC%3DF/', aliases: ['ouro', 'gold', 'xau'] },
  { id: 'SILVER', name: 'Prata (XAG/USD)', kind: 'commodity', currency: 'USD', yahoo: 'SI=F', sourceUrl: 'https://finance.yahoo.com/quote/SI%3DF/', aliases: ['prata', 'silver'] },
  { id: 'BRENT', name: 'Petróleo Brent', kind: 'commodity', currency: 'USD', yahoo: 'BZ=F', sourceUrl: 'https://finance.yahoo.com/quote/BZ%3DF/', aliases: ['petroleo', 'brent'] },

  // Ações Brasil (B3) & FIIs populares
  { id: 'PETR4', name: 'Petrobras PN (PETR4)', kind: 'stock_br', currency: 'BRL', yahoo: 'PETR4.SA', sourceUrl: 'https://finance.yahoo.com/quote/PETR4.SA/', aliases: ['petr4', 'petrobras'] },
  { id: 'VALE3', name: 'Vale ON (VALE3)', kind: 'stock_br', currency: 'BRL', yahoo: 'VALE3.SA', sourceUrl: 'https://finance.yahoo.com/quote/VALE3.SA/', aliases: ['vale3', 'mineradora vale'] },
  { id: 'ITUB4', name: 'Itaú Unibanco (ITUB4)', kind: 'stock_br', currency: 'BRL', yahoo: 'ITUB4.SA', sourceUrl: 'https://finance.yahoo.com/quote/ITUB4.SA/', aliases: ['itub4', 'itau'] },
  { id: 'BBAS3', name: 'Banco do Brasil (BBAS3)', kind: 'stock_br', currency: 'BRL', yahoo: 'BBAS3.SA', sourceUrl: 'https://finance.yahoo.com/quote/BBAS3.SA/', aliases: ['bbas3', 'banco do brasil'] },
  { id: 'BBDC4', name: 'Bradesco (BBDC4)', kind: 'stock_br', currency: 'BRL', yahoo: 'BBDC4.SA', sourceUrl: 'https://finance.yahoo.com/quote/BBDC4.SA/', aliases: ['bbdc4', 'bradesco'] },
  { id: 'WEGE3', name: 'WEG (WEGE3)', kind: 'stock_br', currency: 'BRL', yahoo: 'WEGE3.SA', sourceUrl: 'https://finance.yahoo.com/quote/WEGE3.SA/', aliases: ['wege3', 'weg'] },
  { id: 'MGLU3', name: 'Magazine Luiza (MGLU3)', kind: 'stock_br', currency: 'BRL', yahoo: 'MGLU3.SA', sourceUrl: 'https://finance.yahoo.com/quote/MGLU3.SA/', aliases: ['mglu3', 'magalu', 'magazine luiza'] },
  { id: 'ABEV3', name: 'Ambev (ABEV3)', kind: 'stock_br', currency: 'BRL', yahoo: 'ABEV3.SA', sourceUrl: 'https://finance.yahoo.com/quote/ABEV3.SA/', aliases: ['abev3', 'ambev'] },
  { id: 'B3SA3', name: 'B3 (B3SA3)', kind: 'stock_br', currency: 'BRL', yahoo: 'B3SA3.SA', sourceUrl: 'https://finance.yahoo.com/quote/B3SA3.SA/', aliases: ['b3sa3'] },
  { id: 'PRIO3', name: 'PRIO (PRIO3)', kind: 'stock_br', currency: 'BRL', yahoo: 'PRIO3.SA', sourceUrl: 'https://finance.yahoo.com/quote/PRIO3.SA/', aliases: ['prio3'] },
  { id: 'ELET3', name: 'Eletrobras (ELET3)', kind: 'stock_br', currency: 'BRL', yahoo: 'ELET3.SA', sourceUrl: 'https://finance.yahoo.com/quote/ELET3.SA/', aliases: ['elet3', 'eletrobras'] },
  { id: 'EMBR3', name: 'Embraer (EMBR3)', kind: 'stock_br', currency: 'BRL', yahoo: 'EMBR3.SA', sourceUrl: 'https://finance.yahoo.com/quote/EMBR3.SA/', aliases: ['embr3', 'embraer'] },
  { id: 'MXRF11', name: 'FII Maxi Renda (MXRF11)', kind: 'stock_br', currency: 'BRL', yahoo: 'MXRF11.SA', sourceUrl: 'https://finance.yahoo.com/quote/MXRF11.SA/', aliases: ['mxrf11'] },
  { id: 'HGLG11', name: 'FII CSHG Logística (HGLG11)', kind: 'stock_br', currency: 'BRL', yahoo: 'HGLG11.SA', sourceUrl: 'https://finance.yahoo.com/quote/HGLG11.SA/', aliases: ['hglg11'] },
  { id: 'XPML11', name: 'FII XP Malls (XPML11)', kind: 'stock_br', currency: 'BRL', yahoo: 'XPML11.SA', sourceUrl: 'https://finance.yahoo.com/quote/XPML11.SA/', aliases: ['xpml11'] },
  { id: 'SANB11', name: 'Santander Brasil (SANB11)', kind: 'stock_br', currency: 'BRL', yahoo: 'SANB11.SA', sourceUrl: 'https://finance.yahoo.com/quote/SANB11.SA/', aliases: ['sanb11', 'santander'] },
  { id: 'ITSA4', name: 'Itaúsa (ITSA4)', kind: 'stock_br', currency: 'BRL', yahoo: 'ITSA4.SA', sourceUrl: 'https://finance.yahoo.com/quote/ITSA4.SA/', aliases: ['itsa4', 'itausa'] },
  { id: 'BBSE3', name: 'BB Seguridade (BBSE3)', kind: 'stock_br', currency: 'BRL', yahoo: 'BBSE3.SA', sourceUrl: 'https://finance.yahoo.com/quote/BBSE3.SA/', aliases: ['bbse3', 'bb seguridade'] },
  { id: 'CMIG4', name: 'Cemig (CMIG4)', kind: 'stock_br', currency: 'BRL', yahoo: 'CMIG4.SA', sourceUrl: 'https://finance.yahoo.com/quote/CMIG4.SA/', aliases: ['cmig4', 'cemig'] },
  { id: 'CPLE6', name: 'Copel (CPLE6)', kind: 'stock_br', currency: 'BRL', yahoo: 'CPLE6.SA', sourceUrl: 'https://finance.yahoo.com/quote/CPLE6.SA/', aliases: ['cple6', 'copel'] },
  { id: 'TAEE11', name: 'Taesa (TAEE11)', kind: 'stock_br', currency: 'BRL', yahoo: 'TAEE11.SA', sourceUrl: 'https://finance.yahoo.com/quote/TAEE11.SA/', aliases: ['taee11', 'taesa'] },
  { id: 'SUZB3', name: 'Suzano (SUZB3)', kind: 'stock_br', currency: 'BRL', yahoo: 'SUZB3.SA', sourceUrl: 'https://finance.yahoo.com/quote/SUZB3.SA/', aliases: ['suzb3', 'suzano'] },
  { id: 'KLBN11', name: 'Klabin (KLBN11)', kind: 'stock_br', currency: 'BRL', yahoo: 'KLBN11.SA', sourceUrl: 'https://finance.yahoo.com/quote/KLBN11.SA/', aliases: ['klbn11', 'klabin'] },
  { id: 'RENT3', name: 'Localiza (RENT3)', kind: 'stock_br', currency: 'BRL', yahoo: 'RENT3.SA', sourceUrl: 'https://finance.yahoo.com/quote/RENT3.SA/', aliases: ['rent3', 'localiza'] },
  { id: 'GGBR4', name: 'Gerdau (GGBR4)', kind: 'stock_br', currency: 'BRL', yahoo: 'GGBR4.SA', sourceUrl: 'https://finance.yahoo.com/quote/GGBR4.SA/', aliases: ['ggbr4', 'gerdau'] },
  { id: 'SBSP3', name: 'Sabesp (SBSP3)', kind: 'stock_br', currency: 'BRL', yahoo: 'SBSP3.SA', sourceUrl: 'https://finance.yahoo.com/quote/SBSP3.SA/', aliases: ['sbsp3', 'sabesp'] },
  { id: 'BOVA11', name: 'ETF Ibovespa (BOVA11)', kind: 'stock_br', currency: 'BRL', yahoo: 'BOVA11.SA', sourceUrl: 'https://finance.yahoo.com/quote/BOVA11.SA/', aliases: ['bova11'] },
  { id: 'IVVB11', name: 'ETF S&P 500 BRL (IVVB11)', kind: 'stock_br', currency: 'BRL', yahoo: 'IVVB11.SA', sourceUrl: 'https://finance.yahoo.com/quote/IVVB11.SA/', aliases: ['ivvb11'] },

  // Ações EUA
  { id: 'NVDA', name: 'Nvidia (NVDA)', kind: 'stock_us', currency: 'USD', yahoo: 'NVDA', sourceUrl: 'https://finance.yahoo.com/quote/NVDA/', aliases: ['nvda', 'nvidia'] },
  { id: 'AAPL', name: 'Apple (AAPL)', kind: 'stock_us', currency: 'USD', yahoo: 'AAPL', sourceUrl: 'https://finance.yahoo.com/quote/AAPL/', aliases: ['aapl', 'apple'] },
  { id: 'TSLA', name: 'Tesla (TSLA)', kind: 'stock_us', currency: 'USD', yahoo: 'TSLA', sourceUrl: 'https://finance.yahoo.com/quote/TSLA/', aliases: ['tsla', 'tesla'] },
  { id: 'MSFT', name: 'Microsoft (MSFT)', kind: 'stock_us', currency: 'USD', yahoo: 'MSFT', sourceUrl: 'https://finance.yahoo.com/quote/MSFT/', aliases: ['msft', 'microsoft'] },
  { id: 'AMZN', name: 'Amazon (AMZN)', kind: 'stock_us', currency: 'USD', yahoo: 'AMZN', sourceUrl: 'https://finance.yahoo.com/quote/AMZN/', aliases: ['amzn', 'amazon'] },
  { id: 'GOOGL', name: 'Alphabet / Google (GOOGL)', kind: 'stock_us', currency: 'USD', yahoo: 'GOOGL', sourceUrl: 'https://finance.yahoo.com/quote/GOOGL/', aliases: ['googl', 'alphabet'] },
  { id: 'META', name: 'Meta Platforms (META)', kind: 'stock_us', currency: 'USD', yahoo: 'META', sourceUrl: 'https://finance.yahoo.com/quote/META/', aliases: ['meta platforms'] },
  { id: 'AMD', name: 'AMD (AMD)', kind: 'stock_us', currency: 'USD', yahoo: 'AMD', sourceUrl: 'https://finance.yahoo.com/quote/AMD/', aliases: ['amd'] },
  { id: 'NFLX', name: 'Netflix (NFLX)', kind: 'stock_us', currency: 'USD', yahoo: 'NFLX', sourceUrl: 'https://finance.yahoo.com/quote/NFLX/', aliases: ['nflx', 'netflix'] },
  { id: 'PLTR', name: 'Palantir (PLTR)', kind: 'stock_us', currency: 'USD', yahoo: 'PLTR', sourceUrl: 'https://finance.yahoo.com/quote/PLTR/', aliases: ['pltr', 'palantir'] },
  { id: 'MSTR', name: 'Strategy / MicroStrategy (MSTR)', kind: 'stock_us', currency: 'USD', yahoo: 'MSTR', sourceUrl: 'https://finance.yahoo.com/quote/MSTR/', aliases: ['mstr', 'microstrategy'] },
  { id: 'COIN', name: 'Coinbase (COIN)', kind: 'stock_us', currency: 'USD', yahoo: 'COIN', sourceUrl: 'https://finance.yahoo.com/quote/COIN/', aliases: ['coinbase'] },
  { id: 'KO', name: 'Coca-Cola (KO)', kind: 'stock_us', currency: 'USD', yahoo: 'KO', sourceUrl: 'https://finance.yahoo.com/quote/KO/', aliases: ['coca cola', 'coca-cola'] },
  { id: 'NU', name: 'Nubank (NU)', kind: 'stock_us', currency: 'USD', yahoo: 'NU', sourceUrl: 'https://finance.yahoo.com/quote/NU/', aliases: ['nubank', 'nu holdings'] },
  { id: 'MELI', name: 'Mercado Livre (MELI)', kind: 'stock_us', currency: 'USD', yahoo: 'MELI', sourceUrl: 'https://finance.yahoo.com/quote/MELI/', aliases: ['meli', 'mercado livre'] }
];

const DEFAULT_OVERVIEW_IDS = ['BTC', 'USD-BRL', 'IBOV', 'GOLD', 'SP500'];

function foldText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasAliasMatch(foldedQuery, alias) {
  const a = foldText(alias);
  if (!a) return false;
  if (a.includes('/') || a.includes('&') || a.includes(' ')) {
    return foldedQuery.includes(a);
  }
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(a)}(?:$|[^a-z0-9])`, 'i');
  return re.test(foldedQuery);
}

const NON_MARKET_SITE_RE = /(baixatube|playlist|musica|m[uú]sica|filme(?:\s+de\s+a[cç][aã]o)?|filmes(?:\s+de\s+a[cç][aã]o)?|cinema|s[eé]rie|jogo(?:\s+de\s+a[cç][aã]o)?|smart\s*tv|chromecast|roku|dj\s+ia|baixar\s+(?:o\s+)?app|motor\s+ppl|api\s+p\/?\s*rob[oô]|receita\s+de|telefone|sac\b|2[aª]\s*via|fatura|lan[cç]amentos?\s+netflix|notebook|geladeira|celular|iphone|samsung|carro\s+usado|linguage(?:m|ns)\s+de\s+programa[cç][aã]o|programa[cç][aã]o|arquitetura\s+(?:do|da)|papal[eé]guas|niara\b|compilador)/i;

// Marcas de consumo que só ativam análise financeira quando digitadas sozinhas ou com intenção financeira
const AMBIGUOUS_BRAND_IDS = new Set([
  'AAPL', 'AMZN', 'MSFT', 'NFLX', 'KO', 'MELI', 'NU', 'MGLU3',
  'ITUB4', 'BBDC4', 'BBAS3', 'SANB11', 'ABEV3', 'RENT3', 'SBSP3', 'GOLD', 'SILVER'
]);

const EXPLICIT_FIN_INTENT_RE = /(?:^|\s)(analis[ae]r?|cotac[aã]o|bolsa|investir|comprar\s+ou\s+vender|vale\s+a\s+pena\s+(?:comprar|investir)|melhor\s+(?:pre[cç]o|ponto)\s+de\s+(?:compra|venda)|suporte|resist[eê]ncia|stop\s*-?\s*loss|risco\s*\/?\s*retorno|rsi|m[eé]dia\s+m[oó]vel|dividendos|carteira|fii|etf|cripto|criptomoeda|ativo|ativos|a[cç][oõ]es|b3|nasdaq|nyse|ibovespa|mercado\s+financeiro)(?:\s|$|\?)/i;

/**
 * Detecta se uma pergunta ou busca pede análise do mercado financeiro / ativos.
 * Usa market_engine.ppl.node como fast-path nativo em C11 LTO + catálogo + contexto de chat.
 */
function isMarketQuery(query, options = {}) {
  const raw = String(query || '').trim();
  if (raw.length < 2) return false;
  const folded = foldText(raw);
  const hasExplicitFinIntent = EXPLICIT_FIN_INTENT_RE.test(folded);

  // Nunca disparar análise de mercado para pedidos de resumo/extração de URL ou links de notícias (ex: news.google.com casando "googl")
  const hasUrlInQuery = /https?:\/\/[^\s"'<>]+|\bwww\.[a-z0-9-]+\.[a-z]{2,}|news\.google\.com/i.test(raw);
  if ((options && options.extractUrlMode) || hasUrlInQuery) {
    return false;
  }
  if (!hasExplicitFinIntent && /(?:^|\s)(?:resum[aeir]|summarize|traduza|translate|explic[ae],?\s+traduza|pontos\s+principais\s+desta\s+noticia)\b/i.test(folded)) {
    return false;
  }

  // Nunca confundir saudações em qualquer idioma (ex: "bonjour" != BONJOUR HOLD 0653.HK) com ações da bolsa!
  if (/^(?:oi|ol[aá]|e\s*a[ií]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|opa|salve|obrigad[oa]|valeu|tchau|hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks?|thank\s+you|bye|hola|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|gracias|qu[eé]\s+tal|hallo|guten\s+(?:tag|morgen|abend)|danke|wie\s+geht(?:'s|\s+es)?(?:\s+dir)?|bonjour|salut|bonsoir|merci|[cç]a\s+va|ciao|buongiorno|buonasera|grazie|come\s+stai)[\s!?.]*$/i.test(folded)) {
    return false;
  }

  // Nunca confundir "criptografia" ou clique em chip de aprendizado ("o que você aprendeu sobre...") com análise de Bitcoin/mercado!
  if (/^(?:me\s+conte\s+)?o\s+que\s+(?:voce|vc|tu)\s+(?:aprendeu|pesquisou|estudou)\s+sobre\b/i.test(folded)) {
    return false;
  }
  if (/\bcriptografia\b/i.test(folded) && !hasExplicitFinIntent && !/\b(btc|bitcoin|eth|ethereum|criptomoeda)/i.test(folded)) {
    return false;
  }

  if (NON_MARKET_SITE_RE.test(raw) && !hasExplicitFinIntent && !/\b(btc|eth|petr4|vale3|itub4|bbas3|mxrf11|nvda|tsla|aapl)\b/i.test(folded)) {
    return false;
  }

  const mod = getMarketEnginePpl();
  const skipNativeForGoogleWord = /\bgoogle\b/i.test(folded) && !hasExplicitFinIntent && !/(?:^|[^a-z0-9])googl(?:$|[^a-z0-9])/i.test(folded);
  if (!skipNativeForGoogleWord && mod && typeof mod.is_market_analysis_query === 'function') {
    try {
      if (mod.is_market_analysis_query(raw)) return true;
    } catch (e) {}
  }

  const wordsCount = folded.split(/\s+/).filter(Boolean).length;

  // Match contra ativos do catálogo (marcas ambíguas exigem intenção financeira, contexto de mercado ou consulta curta)
  for (const asset of ASSET_CATALOG) {
    if (asset.aliases.some((al) => hasAliasMatch(folded, al))) {
      if (AMBIGUOUS_BRAND_IDS.has(asset.id)) {
        if (hasExplicitFinIntent || (options && options.inMarketContext) || wordsCount <= 3) {
          return true;
        }
        continue;
      }
      return true;
    }
  }

  // Detecta tickers explícitos da B3 (ex: TAEE11, CMIG4, BBSE3, KNRI11, OIBR3, AZUL4)
  if (/\b[A-Z]{4}(?:3|4|5|6|11|34)\b/.test(raw.toUpperCase())) {
    return true;
  }

  // Palavras explícitas de análise financeira (evita falsos positivos como "filme de ação" ou "preço de notebook")
  if (hasExplicitFinIntent) {
    return true;
  }
  if (/(?:^|\s)(qual\s+(?:o\s+)?melhor\s+(?:para\s+)?comprar|pre[cç]o\s+(?:do|da)\s+(?:dolar|euro|ouro|bitcoin|btc|eth|petr4|vale3)|quanto\s+(?:ta|esta|custa)\s+(?:o|a)\s+(?:dolar|euro|ouro|bitcoin|btc|eth))(?:\s|$|\?)/i.test(folded)) {
    return true;
  }

  // Se o usuário já está em uma conversa ativa sobre mercado financeiro no chat
  if (options && options.inMarketContext) {
    if (/^(?:e\s+(?:o|a|os|as)?\s*)?[a-z0-9.\-/\s]{2,32}\??$/i.test(folded) && wordsCount <= 5) {
      if (!/^(oi|ola|bom dia|boa tarde|boa noite|obrigado|obrigada|valeu|tchau|ok|sim|nao|tudo bem|legal|show|top|ajuda|como baixar|como usar|como funciona)$/i.test(folded)) {
        return true;
      }
    }
    if (/(qual|melhor|pior|compar|explic|como funciona|tenho\s+r?\$?\s*\d|reais|d[oó]lares|lucro|risco|stop|rsi|suporte|resist|alvo|tend[eê]ncia|outro|mais\s+um|agora)/i.test(folded)) {
      return true;
    }
  }

  return false;
}

const QUERY_STOPWORDS = new Set([
  'faca', 'faz', 'fazer', 'uma', 'um', 'uns', 'umas', 'analise', 'analisar', 'analisa',
  'no', 'na', 'nos', 'nas', 'do', 'da', 'dos', 'das', 'de', 'em', 'para', 'pra', 'por',
  'com', 'sem', 'sobre', 'e', 'ou', 'o', 'a', 'os', 'as', 'me', 'te', 'se', 'que', 'qual',
  'quais', 'como', 'esta', 'ta', 'esta', 'estao', 'quanto', 'custa', 'valor', 'preco',
  'cotacao', 'grafico', 'tendencia', 'sinal', 'melhor', 'pior', 'compra', 'comprar',
  'venda', 'vender', 'agora', 'hoje', 'ativo', 'ativos', 'acao', 'acoes', 'cripto',
  'criptomoeda', 'criptomoedas', 'moeda', 'moedas', 'fii', 'fiis', 'etf', 'bolsa',
  'mercado', 'financeiro', 'ponto', 'faixa', 'suporte', 'resistencia', 'stop', 'loss',
  'veja', 'ver', 'olha', 'olhar', 'mostra', 'mostre', 'diga', 'diz', 'fala', 'fale',
  'quero', 'queria', 'pode', 'poderia', 'tambem', 'tb', 'tbm', 'outro', 'outros', 'mais',
  'http', 'https', 'www', 'com', 'org', 'net', 'rss', 'articles', 'news', 'html', 'ghtml',
  'resuma', 'resumo', 'traduza', 'noticia', 'noticias', 'pontos', 'principais', 'portugues',
  'objetiva', 'clara'
]);

/**
 * Extrai termos candidatos que ainda não foram casados pelo catálogo estático (para resolução dinâmica).
 */
function extractUnresolvedCandidateTerms(query, alreadyMatchedAssets = []) {
  const withoutUrls = String(query || '').replace(/https?:\/\/\S+|www\.\S+/gi, ' ');
  const folded = foldText(withoutUrls).replace(/[?!.;:()"]/g, ' ');
  let residual = folded;
  // Remove aliases dos ativos já reconhecidos para sobrar apenas termos desconhecidos
  for (const asset of alreadyMatchedAssets) {
    for (const al of (asset.aliases || [asset.id])) {
      const a = foldText(al);
      if (!a) continue;
      residual = residual.replace(new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(a)}(?:$|[^a-z0-9])`, 'gi'), ' , ');
    }
  }

  const segments = residual.split(/(?:,|\+|\s+vs\s+|\s+versus\s+|\s+e\s+|\s+ou\s+|\/)/i);
  const candidates = [];
  const seen = new Set();

  for (const seg of segments) {
    const words = seg.trim().split(/\s+/).filter((w) => w && !QUERY_STOPWORDS.has(w));
    if (words.length === 0 || words.length > 3) continue;
    const phrase = words.join(' ').trim();
    if (phrase.length < 2 || /^\d+$/.test(phrase) || seen.has(phrase)) continue;
    seen.add(phrase);
    candidates.push(phrase);
  }
  return candidates.slice(0, 4);
}

/**
 * Resolve dinamicamente QUALQUER ativo global (Binance Spot ou Yahoo Finance Search).
 */
async function resolveDynamicAsset(term) {
  const clean = foldText(term);
  if (!clean || clean.length < 2) return null;
  const cached = dynamicSymbolCache.get(clean);
  if (cached !== undefined) {
    // Cache negativo expira em 2 minutos para não envenenar símbolos válidos após falha temporária
    if (cached.asset === null && (Date.now() - (cached.t || 0)) > 2 * 60 * 1000) {
      dynamicSymbolCache.delete(clean);
    } else {
      return cached.asset;
    }
  }

  if (inFlightDynamic.has(clean)) {
    return inFlightDynamic.get(clean);
  }

  const job = (async () => {
    const upperSingle = clean.replace(/[^a-z0-9]/g, '').toUpperCase();
    // 1. Se parece ticker curto único (2-7 letras), tenta par USDT na Binance (ex: WIF, JUP, SEI, WLD, RENDER, KAS, INJ)
    if (!clean.includes(' ') && /^[A-Z]{2,7}$/.test(upperSingle)) {
      const bPrice = await fetchJson(`https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(upperSingle + 'USDT')}`, 2000, 'Mozilla/5.0');
      if (bPrice && Number(bPrice.price) > 0) {
        const asset = {
          id: upperSingle,
          name: `${upperSingle} (Cripto)`,
          kind: 'crypto',
          currency: 'USD',
          binance: `${upperSingle}USDT`,
          yahoo: `${upperSingle}-USD`,
          sourceUrl: `https://www.binance.com/pt-BR/trade/${upperSingle}_USDT`,
          aliases: [clean]
        };
        dynamicSymbolCache.set(clean, { t: Date.now(), asset });
        return asset;
      }
    }

    // 2. Busca universal no Yahoo Finance Search (query2 com fallback para query1)
    let search = await fetchJson(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=6&newsCount=0`, 3200, 'Mozilla/5.0');
    if (!search) {
      search = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=6&newsCount=0`, 3200, 'Mozilla/5.0');
    }
    if (!search) {
      // Falha de rede/429 temporária: não polui o cache negativo
      return null;
    }
    const quotes = Array.isArray(search.quotes) ? search.quotes : [];
    const validTypes = new Set(['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'INDEX', 'MUTUALFUND']);
    const candidates = quotes.filter((q) => q && q.symbol && validTypes.has(String(q.quoteType || '').toUpperCase()));
    if (candidates.length === 0) {
      dynamicSymbolCache.set(clean, { t: Date.now(), asset: null });
      return null;
    }

    // Prefere listagem na B3 (.SA) se disponível para empresas brasileiras
    const best = candidates.find((q) => String(q.symbol).endsWith('.SA')) || candidates[0];
    const sym = String(best.symbol);
    const qType = String(best.quoteType || '').toUpperCase();
    const isBr = sym.endsWith('.SA');
    const displayName = String(best.shortname || best.longname || sym).replace(/\s+/g, ' ').trim();
    const cleanId = sym.replace(/\.SA$/i, '');
    const asset = {
      id: cleanId,
      name: `${displayName} (${cleanId})`,
      kind: qType === 'CRYPTOCURRENCY' ? 'crypto' : (qType === 'CURRENCY' ? 'forex' : (isBr ? 'stock_br' : (qType === 'INDEX' ? 'index' : (qType === 'FUTURE' ? 'commodity' : 'stock_us')))),
      currency: isBr ? 'BRL' : (qType === 'INDEX' ? 'PTS' : 'USD'),
      yahoo: sym,
      sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/`,
      aliases: [clean, cleanId.toLowerCase()]
    };
    dynamicSymbolCache.set(clean, { t: Date.now(), asset });
    return asset;
  })().finally(() => {
    inFlightDynamic.delete(clean);
  });

  inFlightDynamic.set(clean, job);
  return job;
}

/**
 * Extrai todos os ativos mencionados na pergunta (até maxAssets).
 */
function extractRequestedAssets(query, maxAssets = 5, options = {}) {
  const raw = String(query || '').trim();
  const folded = foldText(raw);
  const found = [];
  const seen = new Set();

  const pushAsset = (asset) => {
    if (!asset || seen.has(asset.id) || found.length >= maxAssets) return;
    seen.add(asset.id);
    found.push(asset);
  };

  for (const asset of ASSET_CATALOG) {
    if (asset.aliases.some((al) => hasAliasMatch(folded, al))) {
      pushAsset(asset);
    }
  }

  // Caso especial: "vale" quando acompanhado de intenção financeira ou sozinho
  if (!seen.has('VALE3') && /\bvale\b/.test(folded) && !/vale a pena/.test(folded)) {
    const vale = ASSET_CATALOG.find((a) => a.id === 'VALE3');
    if (vale) pushAsset(vale);
  }

  // Detecta tickers dinâmicos da B3 (ex: TAEE11, CMIG4, SUZB3, RENT3, BBSE3, OIBR3, AZUL4)
  const b3Matches = raw.toUpperCase().match(/\b[A-Z]{4}(?:3|4|5|6|11|34)\b/g) || [];
  for (const ticker of b3Matches) {
    if (seen.has(ticker)) continue;
    pushAsset({
      id: ticker,
      name: `${ticker} (B3)`,
      kind: 'stock_br',
      currency: 'BRL',
      yahoo: `${ticker}.SA`,
      sourceUrl: `https://finance.yahoo.com/quote/${ticker}.SA/`,
      aliases: [ticker.toLowerCase()]
    });
  }

  if (options && options.skipFallback) {
    return found.slice(0, maxAssets);
  }

  // Se o usuário pediu análise genérica de mercado/ativos sem citar nomes específicos
  if (found.length === 0) {
    if (/(cripto|crypto)/i.test(folded)) {
      ['BTC', 'ETH', 'SOL', 'BNB'].forEach((id) => {
        const a = ASSET_CATALOG.find((x) => x.id === id);
        if (a) pushAsset(a);
      });
    } else if (/(acoes|acao|bolsa|b3|fii)/i.test(folded)) {
      ['IBOV', 'PETR4', 'VALE3', 'ITUB4', 'WEGE3'].forEach((id) => {
        const a = ASSET_CATALOG.find((x) => x.id === id);
        if (a) pushAsset(a);
      });
    } else if (/(moeda|cambio|forex)/i.test(folded)) {
      ['USD-BRL', 'EUR-BRL', 'GBP-BRL'].forEach((id) => {
        const a = ASSET_CATALOG.find((x) => x.id === id);
        if (a) pushAsset(a);
      });
    } else {
      DEFAULT_OVERVIEW_IDS.forEach((id) => {
        const a = ASSET_CATALOG.find((x) => x.id === id);
        if (a) pushAsset(a);
      });
    }
  }

  return found.slice(0, maxAssets);
}

function fetchJson(url, timeoutMs = 4500, userAgent = 'Mozilla/5.0') {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const req = https.get(url, {
        headers: {
          'User-Agent': userAgent,
          'Accept': 'application/json'
        }
      }, (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          return done(null);
        }
        let raw = '';
        res.on('data', (c) => {
          raw += c;
          if (raw.length > 500000) res.destroy();
        });
        res.on('end', () => {
          try { done(JSON.parse(raw)); } catch (e) { done(null); }
        });
        res.on('close', () => {
          try { done(raw ? JSON.parse(raw) : null); } catch (e) { done(null); }
        });
      });
      req.on('error', () => done(null));
      req.setTimeout(timeoutMs, () => {
        try { req.destroy(); } catch (e) {}
        done(null);
      });
    } catch (e) {
      done(null);
    }
  });
}

async function getLiveUsdBrlRate() {
  if (usdBrlCache.rate > 0 && (Date.now() - usdBrlCache.ts) < 90 * 1000) {
    return usdBrlCache.rate;
  }
  if (usdBrlInFlight) return usdBrlInFlight;
  usdBrlInFlight = (async () => {
    const data = await fetchJson('https://economia.awesomeapi.com.br/json/daily/USD-BRL/2', 3000);
    if (Array.isArray(data) && data[0] && Number(data[0].bid) > 0) {
      usdBrlCache.rate = Number(data[0].bid);
      usdBrlCache.ts = Date.now();
      return usdBrlCache.rate;
    }
    return usdBrlCache.rate || 0;
  })().finally(() => {
    usdBrlInFlight = null;
  });
  return usdBrlInFlight;
}

async function fetchBinanceCandles(symbol) {
  const [klines, ticker] = await Promise.all([
    fetchJson(`https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=30`, 4200),
    fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`, 3500)
  ]);
  if (!Array.isArray(klines) || klines.length < 5) return null;
  const candles = klines.map((k) => ({
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]) || 0
  })).filter((c) => Number.isFinite(c.close) && c.close > 0);
  if (candles.length < 5) return null;

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] || last;
  const current = (ticker && Number(ticker.lastPrice) > 0) ? Number(ticker.lastPrice) : last.close;
  const pct24h = (ticker && Number.isFinite(Number(ticker.priceChangePercent)))
    ? Number(ticker.priceChangePercent)
    : ((current - prev.close) / prev.close) * 100;
  return {
    provider: 'Binance',
    providerHost: 'binance.com',
    current,
    pct24h,
    candles
  };
}

async function fetchAwesomeCandles(pair) {
  const data = await fetchJson(`https://economia.awesomeapi.com.br/json/daily/${encodeURIComponent(pair)}/30`, 4200);
  if (!Array.isArray(data) || data.length < 5) return null;
  // AwesomeAPI retorna do mais recente para o mais antigo -> invertemos
  const ordered = data.slice().reverse();
  const candles = ordered.map((d) => {
    const close = Number(d.bid);
    const high = Number(d.high) || close;
    const low = Number(d.low) || close;
    return { open: close, high, low, close, volume: 0 };
  }).filter((c) => Number.isFinite(c.close) && c.close > 0);
  if (candles.length < 5) return null;

  const newest = data[0];
  const current = Number(newest.bid) || candles[candles.length - 1].close;
  if (pair === 'USD-BRL' && current > 0) {
    usdBrlCache.rate = current;
    usdBrlCache.ts = Date.now();
  }
  const pct24h = Number.isFinite(Number(newest.pctChange))
    ? Number(newest.pctChange)
    : ((current - candles[candles.length - 2].close) / candles[candles.length - 2].close) * 100;
  return {
    provider: 'AwesomeAPI Câmbio',
    providerHost: 'economia.awesomeapi.com.br',
    current,
    pct24h,
    candles
  };
}

async function fetchYahooCandles(symbol) {
  const encoded = encodeURIComponent(symbol);
  let data = await fetchJson(`https://query2.finance.yahoo.com/v8/finance/chart/${encoded}?range=1mo&interval=1d`, 4500, 'Mozilla/5.0');
  if (!data || !data.chart || !data.chart.result || !data.chart.result[0]) {
    data = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1mo&interval=1d`, 4500, 'Mozilla/5.0');
  }
  const res = data && data.chart && data.chart.result && data.chart.result[0];
  if (!res || !res.indicators || !res.indicators.quote || !res.indicators.quote[0]) return null;
  const q = res.indicators.quote[0];
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const volumes = q.volume || [];
  const candles = [];
  for (let i = 0; i < closes.length; i++) {
    const close = Number(closes[i]);
    if (!Number.isFinite(close) || close <= 0) continue;
    const high = Number.isFinite(Number(highs[i])) && Number(highs[i]) > 0 ? Number(highs[i]) : close;
    const low = Number.isFinite(Number(lows[i])) && Number(lows[i]) > 0 ? Number(lows[i]) : close;
    const open = Number.isFinite(Number(opens[i])) && Number(opens[i]) > 0 ? Number(opens[i]) : close;
    candles.push({ open, high, low, close, volume: Number(volumes[i]) || 0 });
  }
  if (candles.length < 5) return null;

  const meta = res.meta || {};
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] || last;
  const current = (Number(meta.regularMarketPrice) > 0) ? Number(meta.regularMarketPrice) : last.close;
  const prevClose = (Number(meta.chartPreviousClose) > 0 && candles.length <= 2) ? Number(meta.chartPreviousClose) : prev.close;
  const pct24h = prevClose > 0 ? ((current - prevClose) / prevClose) * 100 : 0;

  return {
    provider: 'Yahoo Finance',
    providerHost: 'finance.yahoo.com',
    current,
    pct24h,
    currencyOverride: meta.currency || null,
    longName: meta.shortName || meta.longName || null,
    candles
  };
}

function sma(values, period) {
  if (!values.length) return 0;
  const slice = values.slice(-Math.min(period, values.length));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function computeWilderRsi(closes, period = 14) {
  if (closes.length < 3) return 50;
  const n = Math.min(period, closes.length - 1);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= n; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / n;
  let avgLoss = losses / n;
  for (let i = n + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? Math.abs(diff) : 0;
    avgGain = ((avgGain * (n - 1)) + g) / n;
    avgLoss = ((avgLoss * (n - 1)) + l) / n;
  }

  // Usa market_engine.ppl.node (C11 LTO) para o cálculo exato do RSI
  const mod = getMarketEnginePpl();
  if (mod && typeof mod.compute_rsi_x100 === 'function') {
    try {
      // Normaliza escala para manter precisão mesmo em ativos < $1 ou > $60.000
      const scaleRef = Math.max(avgGain + avgLoss, 1e-9);
      const gScaled = Math.round((avgGain / scaleRef) * 100000);
      const lScaled = Math.round((avgLoss / scaleRef) * 100000);
      return Number(mod.compute_rsi_x100(gScaled, lScaled)) / 100;
    } catch (e) {}
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return (avgGain / (avgGain + avgLoss)) * 100;
}

function computeAtr(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }
  return sma(trs, period);
}

/**
 * Executa a análise técnica completa (PPL + indicadores clássicos) sobre candles OHLC reais.
 */
function computeTechnicalAnalysis(asset, marketData, usdBrlRate = 0) {
  const { current, pct24h, candles, provider, providerHost } = marketData;
  const closes = candles.map((c) => c.close);
  const recent14 = candles.slice(-14);
  const low30 = Math.min(...candles.map((c) => c.low), current);
  const high30 = Math.max(...candles.map((c) => c.high), current);
  const low14 = Math.min(...recent14.map((c) => c.low), current);
  const high14 = Math.max(...recent14.map((c) => c.high), current);

  const sma7 = sma(closes, 7);
  const sma21 = sma(closes, 21);
  const rsi14 = computeWilderRsi(closes, 14);
  const atr14 = Math.max(computeAtr(candles, 14), current * 0.006);

  // Pivot clássico baseado no último fechamento + swing de 14 dias
  const lastC = candles[candles.length - 1];
  const pivot = (lastC.high + lastC.low + current) / 3;
  const pivotS1 = Math.max(low30 * 0.96, (2 * pivot) - lastC.high);
  const pivotR1 = (2 * pivot) - lastC.low;
  const pivotR2 = pivot + (lastC.high - lastC.low);

  // Escala segura para funções inteiras PPL (mantém precisão até para memecoins < $0.0001 como PEPE/SHIB)
  const scaleFactor = current < 0.0001 ? 1e10 : (current < 0.01 ? 1e8 : (current < 1 ? 1e6 : (current < 100 ? 1e4 : 100)));
  const toInt = (v) => Math.max(0, Math.round((Number(v) || 0) * scaleFactor));

  const mod = getMarketEnginePpl();
  let rangePosPct = 50;
  let volatilityBps = 0;
  let signalCode = 3;

  if (mod) {
    try {
      if (typeof mod.compute_range_position_pct === 'function') {
        rangePosPct = Number(mod.compute_range_position_pct(toInt(current), toInt(low30), toInt(high30)));
      }
      if (typeof mod.compute_volatility_bps === 'function') {
        volatilityBps = Number(mod.compute_volatility_bps(toInt(high14), toInt(low14), toInt(current)));
      }
      if (typeof mod.classify_trade_signal === 'function') {
        signalCode = Number(mod.classify_trade_signal(
          Math.round(rsi14 * 100),
          current >= sma7,
          current >= sma21,
          sma7 >= sma21,
          Math.round(pct24h * 100),
          rangePosPct
        ));
      }
    } catch (e) {}
  } else {
    rangePosPct = high30 > low30 ? Math.round(((current - low30) / (high30 - low30)) * 100) : 50;
    volatilityBps = current > 0 ? Math.round(((high14 - low14) / current) * 10000) : 0;
    if (rsi14 <= 32) signalCode = 5;
    else if (rsi14 <= 45 && current >= sma21) signalCode = 4;
    else if (rsi14 >= 72) signalCode = 1;
    else if (rsi14 >= 64) signalCode = 2;
    else signalCode = 3;
  }

  // Faixa técnica de COMPRA (disciplinada: perto de suporte / pullback, nunca acima do preço atual +0.3%)
  const supportAnchor = Math.min(
    current,
    Math.max(low14, (pivotS1 + Math.min(sma21, current)) / 2)
  );
  let buyHigh = signalCode >= 4
    ? current
    : Math.min(current * 0.995, Math.max(supportAnchor, current - atr14 * 0.55));
  let buyLow = Math.max(low30 * 0.97, buyHigh - atr14 * 0.85);
  if (buyLow >= buyHigh) buyLow = buyHigh * 0.975;

  // Faixa técnica de VENDA / ALVO (resistência R1 / SMA / +1.4 a +3.2 ATR, sem extrapolar topos distantes)
  const resistanceAnchor = Math.max(pivotR1, current + atr14 * 1.4);
  let sellLow = Math.max(buyHigh * 1.02, Math.min(resistanceAnchor, current + atr14 * 2.0));
  const rawSellHigh = Math.max(pivotR2, Math.min(high14, current + atr14 * 3.4), sellLow + atr14 * 1.0);
  let sellHigh = Math.max(sellLow * 1.02, Math.min(rawSellHigh, sellLow + atr14 * 2.1));

  // Stop-loss técnico abaixo do suporte de compra (proporcional mesmo para micro-preços como PEPE/SHIB)
  const stopLoss = Math.max(buyLow * 0.5, buyLow - atr14 * 0.95);
  const entryMid = (buyLow + buyHigh) / 2;
  const targetMid = (sellLow + sellHigh) / 2;

  let rr = 0;
  let confidence = 65;
  if (mod) {
    try {
      if (typeof mod.compute_risk_reward_x100 === 'function') {
        rr = Number(mod.compute_risk_reward_x100(toInt(entryMid), toInt(targetMid), toInt(stopLoss))) / 100;
      }
      if (typeof mod.compute_confidence_score === 'function') {
        confidence = Number(mod.compute_confidence_score(candles.length, signalCode, Math.round(rr * 100)));
      }
    } catch (e) {}
  } else {
    rr = entryMid > stopLoss ? (targetMid - entryMid) / (entryMid - stopLoss) : 0;
  }

  const SIGNAL_META = {
    5: { label: '🟢 Compra Forte (Zona de Suporte / Sobrevenda)', short: 'Compra Forte', action: 'Entrada escalonada perto do suporte' },
    4: { label: '🟢 Compra / Acumulação', short: 'Compra', action: 'Boa relação risco/retorno para acumulação gradual' },
    3: { label: '🟡 Neutro (Aguardar Pullback)', short: 'Neutro', action: 'Melhor aguardar recuo até a faixa de compra antes de entrar' },
    2: { label: '🟠 Realização / Venda Parcial', short: 'Venda Parcial', action: 'Região esticada perto de resistência; favorece proteger lucros' },
    1: { label: '🔴 Venda / Cautela', short: 'Cautela / Venda', action: 'Momento vendedor ou sobrecompra forte; evitar compras no topo' }
  };
  const sig = SIGNAL_META[signalCode] || SIGNAL_META[3];

  const trend = (current > sma7 && sma7 > sma21)
    ? 'Alta'
    : (current < sma7 && sma7 < sma21 ? 'Baixa' : 'Lateral / Consolidação');

  const overrideCode = marketData.currencyOverride ? String(marketData.currencyOverride).trim().toUpperCase() : '';
  const validCurrencies = new Set(['BRL', 'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'PTS']);
  const currency = (asset.kind !== 'crypto' && asset.kind !== 'forex' && asset.kind !== 'index' && validCurrencies.has(overrideCode))
    ? overrideCode
    : asset.currency;

  const pct30d = closes[0] > 0 ? ((current - closes[0]) / closes[0]) * 100 : 0;

  return {
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    currency,
    usdBrlRate: currency === 'USD' ? usdBrlRate : 0,
    provider,
    providerHost,
    sourceUrl: asset.sourceUrl,
    current,
    pct24h,
    pct30d,
    sma7,
    sma21,
    rsi14,
    atr14,
    low30,
    high30,
    rangePosPct,
    volatilityPct: volatilityBps / 100,
    buyLow,
    buyHigh,
    sellLow,
    sellHigh,
    stopLoss,
    riskReward: rr,
    signalCode,
    signalLabel: sig.label,
    signalShort: sig.short,
    actionHint: sig.action,
    trend,
    confidence,
    candlesCount: candles.length,
    pplEngine: Boolean(mod),
    updatedAt: new Date().toISOString()
  };
}

async function analyzeSingleAsset(asset, usdBrlRate = 0) {
  const cached = analysisCache.get(asset.id);
  if (cached && cached.result) return cached.result;

  if (inFlightAssets.has(asset.id)) {
    return inFlightAssets.get(asset.id);
  }

  const job = (async () => {
    let marketData = null;
    if (asset.kind === 'crypto' && asset.binance) {
      marketData = await fetchBinanceCandles(asset.binance);
      if (!marketData && asset.yahoo) marketData = await fetchYahooCandles(asset.yahoo);
    } else if (asset.kind === 'forex' && asset.awesome) {
      marketData = await fetchAwesomeCandles(asset.awesome);
      if (!marketData && asset.yahoo) marketData = await fetchYahooCandles(asset.yahoo);
    } else if (asset.yahoo) {
      marketData = await fetchYahooCandles(asset.yahoo);
    }

    if (!marketData) {
      // Stale-while-error: se a API externa oscilar, retorna último snapshot recente sinalizado como stale
      const stale = staleAnalysisCache.get(asset.id);
      if (stale && stale.result) {
        return Object.assign({}, stale.result, { stale: true });
      }
      return null;
    }
    const result = computeTechnicalAnalysis(asset, marketData, usdBrlRate);
    analysisCache.set(asset.id, { t: Date.now(), result });
    staleAnalysisCache.set(asset.id, { t: Date.now(), result });
    return result;
  })().finally(() => {
    inFlightAssets.delete(asset.id);
  });

  inFlightAssets.set(asset.id, job);
  return job;
}

/**
 * Analisa todos os ativos solicitados em uma pergunta (catálogo + resolução dinâmica global em paralelo).
 */
async function analyzeQuery(query, options = {}) {
  const maxAssets = Math.max(1, Math.min(6, Number(options.maxAssets) || 5));
  let assets = extractRequestedAssets(query, maxAssets, { skipFallback: true });

  // Tenta resolver dinamicamente ativos/empresas não presentes no catálogo (ex: "totvs", "brahma", "wif", "jup", "disney")
  if (assets.length < maxAssets) {
    const unresolved = extractUnresolvedCandidateTerms(query, assets);
    if (unresolved.length > 0) {
      const resolvedList = await Promise.allSettled(
        unresolved.slice(0, maxAssets - assets.length).map((t) => resolveDynamicAsset(t))
      );
      const seen = new Set(assets.map((a) => a.id));
      for (const r of resolvedList) {
        if (r.status === 'fulfilled' && r.value && !seen.has(r.value.id) && assets.length < maxAssets) {
          seen.add(r.value.id);
          assets.push(r.value);
        }
      }
    }
  }

  // Se nada específico foi encontrado e não foi pedido strict, cai no panorama padrão
  if (assets.length === 0 && !(options && options.strict)) {
    assets = extractRequestedAssets(query, maxAssets, { skipFallback: false });
  }

  if (assets.length === 0) {
    return {
      ok: false,
      query: String(query || '').trim(),
      assetsCount: 0,
      usdBrlRate: 0,
      pplEngine: Boolean(getMarketEnginePpl()),
      generatedAt: new Date().toISOString(),
      items: [],
      sources: []
    };
  }

  const needsUsdBrl = assets.some((a) => a.currency === 'USD');
  const usdBrlRate = needsUsdBrl ? await getLiveUsdBrlRate() : 0;

  const settled = await Promise.allSettled(
    assets.map((asset) => analyzeSingleAsset(asset, usdBrlRate))
  );
  const items = settled
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value);

  const sources = items.map((it) => ({
    title: `${it.name} — ${it.provider}`,
    url: it.sourceUrl,
    host: it.providerHost,
    snippet: `Preço atual: ${formatPrice(it.current, it.currency)} (${formatPct(it.pct24h)}) • Sinal: ${it.signalShort} • Compra: ${formatPrice(it.buyLow, it.currency)}–${formatPrice(it.buyHigh, it.currency)} • Venda: ${formatPrice(it.sellLow, it.currency)}–${formatPrice(it.sellHigh, it.currency)}`,
    date: 'Tempo real'
  }));

  return {
    ok: items.length > 0,
    query: String(query || '').trim(),
    assetsCount: items.length,
    usdBrlRate,
    pplEngine: Boolean(getMarketEnginePpl()),
    generatedAt: new Date().toISOString(),
    items,
    sources
  };
}

/**
 * Gera sugestões interativas de continuação baseadas nos ativos analisados.
 */
function buildMarketFollowUpSuggestions(items = []) {
  const seenIds = new Set((items || []).map((i) => i.id));
  const out = [];
  if (Array.isArray(items) && items.length >= 2) {
    out.push('🏆 Qual deles está melhor para comprar?');
  }
  const presets = [
    { id: 'ETH', label: '📊 Analisar Ethereum e Solana' },
    { id: 'GOLD', label: '🥇 Analisar Ouro e Ibovespa' },
    { id: 'PETR4', label: '🇧🇷 Analisar PETR4 e VALE3' },
    { id: 'NVDA', label: '🇺🇸 Analisar Nvidia e Apple' },
    { id: 'BTC', label: '₿ Analisar Bitcoin e Dólar' }
  ];
  for (const p of presets) {
    if (!seenIds.has(p.id) && out.length < 3) {
      out.push(p.label);
    }
  }
  out.push('❓ Explicar RSI e Stop-Loss');
  return out.slice(0, 4);
}

/**
 * Responde perguntas interativas sobre a análise (comparação, explicação de indicadores, simulação de aporte).
 * Retorna null se o usuário pediu a análise de novos ativos.
 */
async function answerInteractiveMarketFollowUp(query, lastItems = []) {
  const folded = foldText(query);
  const explicitAssets = extractRequestedAssets(query, 5, { skipFallback: true });

  // 1. Explicação educativa de indicadores técnicos (RSI, Stop-Loss, SMA, Suporte/Resistência, Risco/Retorno)
  if (explicitAssets.length === 0 && /(explic|o que e|o que significa|como funciona|como usar)/i.test(folded) && /(rsi|stop|sma|media movel|suporte|resistencia|risco|retorno|pullback|sinal)/i.test(folded)) {
    const sample = Array.isArray(lastItems) && lastItems[0] ? lastItems[0] : null;
    const sampleTxt = sample
      ? `\n\n📌 Exemplo real agora em ${sample.name}:\n• RSI(14) está em ${sample.rsi14.toFixed(1)} (${sample.rsi14 <= 35 ? 'sobrevendido / descontado' : (sample.rsi14 >= 65 ? 'esticado / sobrecomprado' : 'equilibrado')})\n• Suporte (compra): ${formatPrice(sample.buyLow, sample.currency)} a ${formatPrice(sample.buyHigh, sample.currency)}\n• Resistência (venda): ${formatPrice(sample.sellLow, sample.currency)} a ${formatPrice(sample.sellHigh, sample.currency)}\n• Stop-loss de proteção: ${formatPrice(sample.stopLoss, sample.currency)} (Risco/Retorno ${sample.riskReward.toFixed(2)}:1)`
      : '';
    return {
      handled: true,
      reply: [
        '📘 Guia simples dos indicadores usados pelo Agente:',
        '• RSI (0 a 100): mede se o ativo está barato ou esticado. Abaixo de 35 costuma indicar sobrevenda (desconto); acima de 65–70 indica sobrecompra (região de realizar lucro).',
        '• Faixa de Compra (Suporte): região onde o preço tende a encontrar compradores — ideal para entrar aos poucos.',
        '• Faixa de Venda (Resistência): região de alvo para realizar lucro parcial ou total.',
        '• Stop-Loss: preço limite para encerrar a operação se o mercado cair contra você, protegendo seu capital.',
        '• Médias 7d / 21d (SMA): mostram a direção da tendência de curto e médio prazo.' + sampleTxt,
        'Digite qualquer ativo (ex: Ouro, PETR4, ETH, Tesla, Nubank) para ver na prática!'
      ].join('\n\n'),
      suggestions: buildMarketFollowUpSuggestions(lastItems)
    };
  }

  // 2. Simulação educativa de divisão de capital (suporta formatos BR "1.000,50", US "1000.50", BRL e USD)
  const moneyMatch = folded.match(/(?:tenho|investir|aplicar|dividir|comprar\s+com|com)\s*(r\$|rs|us\$|\$)?\s*(\d[\d.,]*)(?:\s*(reais|brl|dolares|dolar|usd))?/i);
  if (moneyMatch && (Array.isArray(lastItems) && lastItems.length > 0)) {
    const rawStr = String(moneyMatch[2] || '').trim();
    let normalizedNum = rawStr;
    if (rawStr.includes(',') && rawStr.includes('.')) {
      normalizedNum = rawStr.lastIndexOf(',') > rawStr.lastIndexOf('.')
        ? rawStr.replace(/\./g, '').replace(',', '.')
        : rawStr.replace(/,/g, '');
    } else if (rawStr.includes(',')) {
      normalizedNum = /,\d{1,2}$/.test(rawStr) ? rawStr.replace(',', '.') : rawStr.replace(/,/g, '');
    } else if (rawStr.includes('.')) {
      normalizedNum = /\.\d{1,2}$/.test(rawStr) ? rawStr : rawStr.replace(/\./g, '');
    }
    const amount = Number(normalizedNum);
    const prefixCur = String(moneyMatch[1] || '').toLowerCase();
    const suffixCur = String(moneyMatch[3] || '').toLowerCase();
    const simCurrency = (prefixCur === 'us$' || prefixCur === '$' || /dolar|usd/.test(suffixCur)) ? 'USD' : 'BRL';
    if (Number.isFinite(amount) && amount >= 10) {
      const target = explicitAssets.length > 0
        ? (lastItems.find((i) => i.id === explicitAssets[0].id) || lastItems[0])
        : lastItems.slice().sort((a, b) => (b.signalCode - a.signalCode) || (b.riskReward - a.riskReward))[0];
      const part1 = amount * 0.4;
      const part2 = amount * 0.4;
      const reserve = amount * 0.2;
      const entryMid = (target.buyLow + target.buyHigh) / 2;
      const riskPct = entryMid > 0 ? Math.max(1, ((entryMid - target.stopLoss) / entryMid) * 100) : 5;
      const targetMid = (target.sellLow + target.sellHigh) / 2;
      const gainPct = entryMid > 0 ? Math.max(1, ((targetMid - entryMid) / entryMid) * 100) : 10;
      const maxLoss = (amount * 0.8) * (riskPct / 100);
      const estGain = (amount * 0.8) * (gainPct / 100);
      return {
        handled: true,
        reply: [
          `💼 Simulação educativa de gestão de risco com ${formatPrice(amount, simCurrency)} em ${target.name}:`,
          `• 1ª entrada (40% = ${formatPrice(part1, simCurrency)}): perto de ${formatPrice(target.buyHigh, target.currency)}`,
          `• 2ª entrada (40% = ${formatPrice(part2, simCurrency)}): caso recue até ${formatPrice(target.buyLow, target.currency)}`,
          `• Caixa de segurança (20% = ${formatPrice(reserve, simCurrency)}): mantido livre para oportunidades ou emergência`,
          `• Stop-loss em ${formatPrice(target.stopLoss, target.currency)}: risco estimado de ~${formatPrice(maxLoss, simCurrency)} (-${riskPct.toFixed(1)}%)`,
          `• Alvo médio em ${formatPrice(targetMid, target.currency)}: potencial estimado de ~+${formatPrice(estGain, simCurrency)} (+${gainPct.toFixed(1)}%) | R/R ${target.riskReward.toFixed(2)}:1`,
          '⚠️ Simulação puramente educativa baseada em análise técnica; diversifique e nunca invista dinheiro essencial.'
        ].join('\n\n'),
        suggestions: buildMarketFollowUpSuggestions(lastItems)
      };
    }
  }

  // 3. Comparação / Ranking ("qual melhor comprar agora?", "compara eles", "qual está melhor?")
  if (explicitAssets.length === 0 && /(qual\s+(?:deles|ativo|esta|ta|o)?\s*melhor|melhor\s+(?:para\s+)?comprar|compara|ranking|o\s+que\s+comprar|onde\s+investir)/i.test(folded)) {
    let pool = Array.isArray(lastItems) && lastItems.length >= 2 ? lastItems : null;
    if (!pool) {
      const scan = await analyzeQuery('Bitcoin, Ethereum, Dólar, PETR4, Ouro');
      pool = scan && scan.ok ? scan.items : [];
    }
    if (pool.length > 0) {
      const ranked = pool.slice().sort((a, b) => {
        if (b.signalCode !== a.signalCode) return b.signalCode - a.signalCode;
        return (b.riskReward || 0) - (a.riskReward || 0);
      });
      const lines = ['🏆 Comparativo Técnico em Tempo Real (melhor relação risco/retorno):'];
      ranked.forEach((it, idx) => {
        const medal = idx === 0 ? '1º 🥇' : (idx === 1 ? '2º 🥈' : `${idx + 1}º`);
        lines.push(
          `${medal} ${it.name} — ${formatPrice(it.current, it.currency)} (${formatPct(it.pct24h)})\n` +
          `   ${it.signalLabel} | Compra: ${formatPrice(it.buyLow, it.currency)}–${formatPrice(it.buyHigh, it.currency)} | Alvo: ${formatPrice(it.sellLow, it.currency)}–${formatPrice(it.sellHigh, it.currency)} | RSI: ${it.rsi14.toFixed(1)} | R/R ${it.riskReward.toFixed(2)}:1`
        );
      });
      const top = ranked[0];
      lines.push(`📌 Destaque técnico agora: ${top.name} apresenta o melhor equilíbrio entre ponto de entrada (${top.signalShort}) e Risco/Retorno (${top.riskReward.toFixed(2)}:1).`);
      lines.push('💡 Quer analisar algum outro ativo específico? É só digitar o nome ou código (ex: Solana, VALE3, Nvidia, Itaú, PEPE)!');
      lines.push('⚠️ Análise técnica educativa com dados reais; não garante resultado futuro.');
      return {
        handled: true,
        items: ranked,
        reply: lines.join('\n\n'),
        suggestions: buildMarketFollowUpSuggestions(ranked)
      };
    }
  }

  return null;
}

function formatPrice(val, currency = 'BRL') {
  const n = Number(val);
  if (!Number.isFinite(n)) return '--';
  let decimals = 2;
  if (currency === 'PTS' || currency === 'JPY') decimals = 0;
  else if (n > 0 && n < 0.0001) decimals = 8;
  else if (n > 0 && n < 0.01) decimals = 6;
  else if (n > 0 && n < 1) decimals = 4;
  else if (currency === 'BRL' && n < 20) decimals = 2;
  else if (n >= 1000) decimals = 2;

  const formatted = n.toLocaleString('pt-BR', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
  if (currency === 'BRL') return `R$ ${formatted}`;
  if (currency === 'USD') return `US$ ${formatted}`;
  if (currency === 'EUR') return `€ ${formatted}`;
  if (currency === 'GBP') return `£ ${formatted}`;
  if (currency === 'JPY') return `¥ ${formatted}`;
  if (currency === 'PTS') return `${formatted} pts`;
  return `${currency} ${formatted}`;
}

function formatPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0,00%';
  const sign = n >= 0 ? '+' : '';
  return `${sign}${n.toFixed(2).replace('.', ',')}%`;
}

function formatPriceWithBrl(val, currency, usdBrlRate) {
  const main = formatPrice(val, currency);
  if (currency === 'USD' && usdBrlRate > 0) {
    return `${main} (≈ ${formatPrice(val * usdBrlRate, 'BRL')})`;
  }
  return main;
}

/**
 * Formata relatório em Markdown estruturado para o card "RESPOSTA DA IA" na busca.
 */
function formatMarketReportMarkdown(report, sourceStartIndex = 1) {
  if (!report || !Array.isArray(report.items) || report.items.length === 0) return '';
  const blocks = [];
  const headerTitles = report.items.map((i) => i.name).join(' • ');
  blocks.push(`### 📊 Análise do Mercado Financeiro em Tempo Real — ${headerTitles}`);

  report.items.forEach((item, idx) => {
    const cite = `[${sourceStartIndex + idx}]`;
    const priceTxt = formatPriceWithBrl(item.current, item.currency, item.usdBrlRate);
    const buyRange = `${formatPrice(item.buyLow, item.currency)} a ${formatPrice(item.buyHigh, item.currency)}`;
    const buyBrl = (item.currency === 'USD' && item.usdBrlRate > 0)
      ? ` (≈ ${formatPrice(item.buyLow * item.usdBrlRate, 'BRL')} a ${formatPrice(item.buyHigh * item.usdBrlRate, 'BRL')})`
      : '';
    const sellRange = `${formatPrice(item.sellLow, item.currency)} a ${formatPrice(item.sellHigh, item.currency)}`;
    const sellBrl = (item.currency === 'USD' && item.usdBrlRate > 0)
      ? ` (≈ ${formatPrice(item.sellLow * item.usdBrlRate, 'BRL')} a ${formatPrice(item.sellHigh * item.usdBrlRate, 'BRL')})`
      : '';
    const stopTxt = formatPriceWithBrl(item.stopLoss, item.currency, item.usdBrlRate);

    blocks.push([
      `**${item.name}** — **${priceTxt}** (${formatPct(item.pct24h)} hoje | ${formatPct(item.pct30d)} em 30d) ${cite}`,
      `• **Recomendação técnica:** ${item.signalLabel} — ${item.actionHint}.`,
      `• **Melhor faixa de compra (Suporte):** **${buyRange}**${buyBrl}`,
      `• **Melhor faixa de venda / alvo (Resistência):** **${sellRange}**${sellBrl}`,
      `• **Stop-loss técnico (proteção):** ${stopTxt} • **Risco/Retorno:** ${item.riskReward.toFixed(2)}:1`,
      `• **Indicadores (Motor PPL):** Tendência **${item.trend}** • RSI(14): **${item.rsi14.toFixed(1)}** • SMA7: ${formatPrice(item.sma7, item.currency)} • SMA21: ${formatPrice(item.sma21, item.currency)} • Confluência: ${item.confidence}%`
    ].join('\n'));
  });

  blocks.push('⚠️ *Análise técnica educativa com cotações reais e indicadores do Motor PPL — não garante lucro futuro. Use sempre stop-loss, diversificação e nunca arrisque dinheiro que não possa perder.*');
  return blocks.join('\n\n');
}

/**
 * Formata relatório em texto simples limpo (sem asteriscos markdown) para o chat do Agente Papaléguas IA.
 */
function formatMarketReportPlainText(report, lang = 'pt') {
  if (!report || !Array.isArray(report.items) || report.items.length === 0) return '';
  const l = String(lang || 'pt').toLowerCase().slice(0, 2);
  const L = {
    pt: {
      title: '📊 Análise de Mercado em Tempo Real (Motor PPL):',
      today: 'hoje', to: 'a', signal: 'Sinal', buy: 'Melhor compra (suporte)', sell: 'Melhor venda / alvo',
      stop: 'Stop-loss (proteção)', rr: 'Risco/Retorno', trend: 'Tendência', ma: 'Médias 7/21d',
      tip: '💡 Dica: você pode pedir análise de qualquer ativo (ex: "analise Bitcoin, Dólar, PETR4, VALE3, Ouro, Ethereum, Nvidia").',
      warn: '⚠️ Análise técnica educativa com dados reais; não garante resultado futuro. Sempre use gestão de risco.'
    },
    en: {
      title: '📊 Real-Time Market Analysis (PPL Engine):',
      today: 'today', to: 'to', signal: 'Signal', buy: 'Best buy zone (support)', sell: 'Target / sell zone',
      stop: 'Stop-loss (protection)', rr: 'Risk/Reward', trend: 'Trend', ma: '7/21d MA',
      tip: '💡 Tip: you can ask for live analysis of any asset (e.g. "analyze Bitcoin, Gold, Ethereum, Nvidia, Apple").',
      warn: '⚠️ Educational technical analysis using live market data; not financial advice. Always manage risk.'
    },
    es: {
      title: '📊 Análisis de Mercado en Tiempo Real (Motor PPL):',
      today: 'hoy', to: 'a', signal: 'Señal', buy: 'Mejor zona de compra (soporte)', sell: 'Objetivo / venta',
      stop: 'Stop-loss (protección)', rr: 'Riesgo/Beneficio', trend: 'Tendencia', ma: 'Medias 7/21d',
      tip: '💡 Consejo: puedes pedir análisis de cualquier activo (ej.: "analiza Bitcoin, Oro, Ethereum, Nvidia").',
      warn: '⚠️ Análisis técnico educativo con datos reales; no es asesoría financiera. Gestiona siempre tu riesgo.'
    },
    de: {
      title: '📊 Echtzeit-Marktanalyse (PPL-Engine):',
      today: 'heute', to: 'bis', signal: 'Signal', buy: 'Beste Kaufzone (Unterstützung)', sell: 'Verkaufsziel',
      stop: 'Stop-Loss (Schutz)', rr: 'Chance/Risiko', trend: 'Trend', ma: '7/21T-Durchschnitt',
      tip: '💡 Tipp: Du kannst jederzeit eine Analyse für Bitcoin, Gold, Ethereum, Nvidia oder Aktien anfordern.',
      warn: '⚠️ Technische Analyse zu Bildungszwecken auf Basis realer Marktdaten; keine Anlageberatung.'
    },
    fr: {
      title: '📊 Analyse de Marché en Temps Réel (Moteur PPL) :',
      today: 'aujourd’hui', to: 'à', signal: 'Signal', buy: 'Meilleure zone d’achat (support)', sell: 'Objectif / vente',
      stop: 'Stop-loss (protection)', rr: 'Risque/Rendement', trend: 'Tendance', ma: 'Moyennes 7/21j',
      tip: '💡 Astuce : vous pouvez demander l’analyse de n’importe quel actif (ex. : Bitcoin, Or, Ethereum, Nvidia).',
      warn: '⚠️ Analyse technique éducative basée sur des données réelles ; ne constitue pas un conseil financier.'
    },
    it: {
      title: '📊 Analisi di Mercato in Tempo Reale (Motore PPL):',
      today: 'oggi', to: 'a', signal: 'Segnale', buy: 'Miglior zona acquisto (supporto)', sell: 'Obiettivo / vendita',
      stop: 'Stop-loss (protezione)', rr: 'Rischio/Rendimento', trend: 'Tendenza', ma: 'Medie 7/21g',
      tip: '💡 Suggerimento: puoi chiedere l’analisi di qualsiasi asset (es. Bitcoin, Oro, Ethereum, Nvidia).',
      warn: '⚠️ Analisi tecnica educativa con dati reali; non è consulenza finanziaria. Gestisci sempre il rischio.'
    }
  }[l] || null;
  const t = L || {
    title: '📊 Real-Time Market Analysis (PPL Engine):',
    today: 'today', to: 'to', signal: 'Signal', buy: 'Best buy zone (support)', sell: 'Target / sell zone',
    stop: 'Stop-loss (protection)', rr: 'Risk/Reward', trend: 'Trend', ma: '7/21d MA',
    tip: '💡 Tip: you can ask for live analysis of any asset (e.g. "analyze Bitcoin, Gold, Ethereum, Nvidia, Apple").',
    warn: '⚠️ Educational technical analysis using live market data; not financial advice. Always manage risk.'
  };
  const translateTerm = (s) => {
    if (l === 'pt') return String(s || '');
    const map = {
      en: { 'COMPRA FORTE': 'STRONG BUY', 'COMPRA': 'BUY', 'VENDA FORTE': 'STRONG SELL', 'VENDA': 'SELL', 'NEUTRO': 'NEUTRAL', 'AGUARDAR': 'HOLD / WAIT', 'ALTA': 'UPTREND', 'BAIXA': 'DOWNTREND', 'LATERAL': 'SIDEWAYS' },
      es: { 'COMPRA FORTE': 'COMPRA FUERTE', 'VENDA FORTE': 'VENTA FUERTE', 'VENDA': 'VENTA', 'AGUARDAR': 'ESPERAR', 'ALTA': 'ALCISTA', 'BAIXA': 'BAJISTA' },
      de: { 'COMPRA FORTE': 'STARKER KAUF', 'COMPRA': 'KAUF', 'VENDA FORTE': 'STARKER VERKAUF', 'VENDA': 'VERKAUF', 'AGUARDAR': 'ABWARTEN', 'ALTA': 'AUFWÄRTS', 'BAIXA': 'ABWÄRTS', 'LATERAL': 'SEITWÄRTS' },
      fr: { 'COMPRA FORTE': 'ACHAT FORT', 'COMPRA': 'ACHAT', 'VENDA FORTE': 'VENTE FORTE', 'VENDA': 'VENTE', 'AGUARDAR': 'ATTENDRE', 'ALTA': 'HAUSSIÈRE', 'BAIXA': 'BAISSIÈRE', 'LATERAL': 'LATÉRALE' },
      it: { 'COMPRA FORTE': 'ACQUISTO FORTE', 'COMPRA': 'ACQUISTO', 'VENDA FORTE': 'VENDITA FORTE', 'VENDA': 'VENDITA', 'AGUARDAR': 'ATTENDERE', 'ALTA': 'RIALZISTA', 'BAIXA': 'RIBASSISTA', 'LATERAL': 'LATERALE' }
    }[l] || {};
    let out = String(s || '');
    for (const [k, v] of Object.entries(map)) out = out.replace(new RegExp(k, 'gi'), v);
    return out;
  };
  const parts = [t.title];

  for (const item of report.items) {
    const priceTxt = l === 'pt'
      ? formatPriceWithBrl(item.current, item.currency, item.usdBrlRate)
      : formatPrice(item.current, item.currency);
    const buyRange = `${formatPrice(item.buyLow, item.currency)} ${t.to} ${formatPrice(item.buyHigh, item.currency)}`;
    const sellRange = `${formatPrice(item.sellLow, item.currency)} ${t.to} ${formatPrice(item.sellHigh, item.currency)}`;
    const stopTxt = formatPrice(item.stopLoss, item.currency);

    parts.push([
      `▸ ${item.name}: ${priceTxt} (${formatPct(item.pct24h)} ${t.today})`,
      `  ${t.signal}: ${translateTerm(item.signalLabel)}`,
      `  • ${t.buy}: ${buyRange}`,
      `  • ${t.sell}: ${sellRange}`,
      `  • ${t.stop}: ${stopTxt} | ${t.rr}: ${item.riskReward.toFixed(2)}:1`,
      `  • ${t.trend}: ${translateTerm(item.trend)} | RSI(14): ${item.rsi14.toFixed(1)} | ${t.ma}: ${formatPrice(item.sma7, item.currency)} / ${formatPrice(item.sma21, item.currency)}`
    ].join('\n'));
  }

  parts.push(t.tip);
  parts.push(t.warn);
  return parts.join('\n\n');
}

module.exports = {
  ASSET_CATALOG,
  isMarketQuery,
  extractRequestedAssets,
  extractUnresolvedCandidateTerms,
  resolveDynamicAsset,
  computeTechnicalAnalysis,
  analyzeSingleAsset,
  analyzeQuery,
  buildMarketFollowUpSuggestions,
  answerInteractiveMarketFollowUp,
  formatMarketReportMarkdown,
  formatMarketReportPlainText,
  formatPrice,
  formatPct
};
