const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

class WarpManager {
  constructor(options = {}) {
    this.socksPort = options.socksPort || Number(process.env.WARP_SOCKS_PORT || 40000);
    this.socksHost = options.socksHost || '127.0.0.1';
    this.isConnected = false;
    this.startAttempted = false;
    this.dataDir = options.dataDir || path.join(os.homedir(), '.papaleguas_warp');
    this.configPath = path.join(this.dataDir, 'config.json');
    this.binPath = options.binPath || path.join(__dirname, '..', 'bin', 'usque');
    this.child = null;
  }

  checkPortAvailability(host, port) {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      socket.setTimeout(1000);
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.on('error', () => {
        socket.destroy();
        resolve(false);
      });
      socket.connect(port, host);
    });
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
      return true;
    } catch (e) {
      return false;
    }
  }

  async ensureRunning() {
    let status = await this.checkWarpStatus();
    if (status.connected) return status;
    if (!this.startAttempted) {
      this.startAttempted = true;
      this.spawnDaemon();
    }
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      status = await this.checkWarpStatus();
      if (status.connected) return status;
    }
    return status;
  }
}

module.exports = WarpManager;
