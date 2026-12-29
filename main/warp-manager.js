const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { checkPortAvailability, attachDaemonChildHandlers, ensureDaemonRunning } = require('./security/socks-daemon-helper');

class WarpManager {
  constructor(options = {}) {
    this.socksPort = options.socksPort || Number(process.env.WARP_SOCKS_PORT || 40000);
    this.socksHost = options.socksHost || '127.0.0.1';
    this.isConnected = false;
    this.startAttempted = false;
    this.retryCooldownMs = Number.isFinite(options.retryCooldownMs) ? options.retryCooldownMs : 30000;
    this.maxStartAttempts = options.maxAttempts || 20;
    this.pollIntervalMs = options.intervalMs || 300;
    this.dataDir = options.dataDir || path.join(os.homedir(), '.papaleguas_warp');
    this.configPath = path.join(this.dataDir, 'config.json');
    this.binPath = options.binPath || path.join(__dirname, '..', 'bin', 'usque');
    this.child = null;
    this._lastSpawnAt = 0;
    this._ensurePromise = null;
    this._spawnFailed = false;
    this._childExited = false;
  }

  checkPortAvailability(host, port) {
    return checkPortAvailability(host, port, 1000);
  }

  async checkWarpStatus() {
    const isPortOpen = await this.checkPortAvailability(this.socksHost, this.socksPort);
    this.isConnected = isPortOpen;
    return {
      connected: isPortOpen,
      host: this.socksHost,
      port: this.socksPort,
      proxyUrl: `socks5://${this.socksHost}:${this.socksPort}`
    };
  }

  ensureConfig() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    } catch (e) {}
    if (fs.existsSync(this.configPath)) return true;
    if (!fs.existsSync(this.binPath)) return false;
    try {
      execFileSync(this.binPath, ['register', '--accept-tos', '-c', this.configPath], {
        stdio: 'ignore',
        timeout: 20000
      });
      return fs.existsSync(this.configPath);
    } catch (e) {
      return false;
    }
  }

  spawnDaemon() {
    if (!fs.existsSync(this.binPath)) return false;
    if (!this.ensureConfig()) return false;
    try {
      const child = spawn(
        this.binPath,
        ['l4-socks', '-c', this.configPath, '-b', this.socksHost, '-p', String(this.socksPort)],
        {
          detached: true,
          stdio: 'ignore'
        }
      );
      if (child && child.unref) child.unref();
      this.child = child;
      attachDaemonChildHandlers(this, child);
      return true;
    } catch (e) {
      return false;
    }
  }

  async ensureRunning() {
    return ensureDaemonRunning(this, {
      checkStatus: () => this.checkWarpStatus(),
      spawnDaemon: () => this.spawnDaemon(),
      retryCooldownMs: this.retryCooldownMs,
      maxAttempts: this.maxStartAttempts,
      intervalMs: this.pollIntervalMs
    });
  }
}

module.exports = WarpManager;
