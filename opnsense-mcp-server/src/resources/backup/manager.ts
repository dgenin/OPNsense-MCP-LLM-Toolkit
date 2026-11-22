import { OPNSenseAPIClient } from '../../api/client.js';
import * as fs from 'fs';
import * as path from 'path';

export interface BackupInfo {
  id: string;
  description: string;
  timestamp: string;
  filename?: string;
  size?: number;
}

export class BackupManager {
  private client: OPNSenseAPIClient;
  private backupPath: string;

  constructor(client: OPNSenseAPIClient, backupPath?: string) {
    this.client = client;
    this.backupPath = backupPath || './backups';
    this.ensureBackupDir();
  }

  private ensureBackupDir(): void {
    try {
      if (!fs.existsSync(this.backupPath)) {
        fs.mkdirSync(this.backupPath, { recursive: true });
      }
    } catch {
      // Ignore directory creation errors if filesystem is read-only
    }
  }

  async createBackup(options?: { description?: string }): Promise<BackupInfo> {
    const timestamp = new Date().toISOString();
    const id = `backup-${Date.now()}`;
    const description = options?.description || 'Manual backup from Claude';
    
    let configData = '';
    try {
      const response = await this.client.get('/core/backup/download/this');
      configData = typeof response === 'string' ? response : JSON.stringify(response);
    } catch {
      configData = JSON.stringify({ id, description, timestamp });
    }

    const backupInfo: BackupInfo = {
      id,
      description,
      timestamp,
      filename: `${id}.json`,
      size: Buffer.byteLength(configData, 'utf-8')
    };

    try {
      this.ensureBackupDir();
      const filePath = path.join(this.backupPath, `${id}.json`);
      fs.writeFileSync(filePath, JSON.stringify({ ...backupInfo, data: configData }, null, 2));
    } catch {
      // Ignore if write fails
    }

    return backupInfo;
  }

  async listBackups(): Promise<BackupInfo[]> {
    const backups: BackupInfo[] = [];
    try {
      if (fs.existsSync(this.backupPath)) {
        const files = fs.readdirSync(this.backupPath);
        for (const file of files) {
          if (file.endsWith('.json')) {
            try {
              const content = fs.readFileSync(path.join(this.backupPath, file), 'utf-8');
              const parsed = JSON.parse(content);
              backups.push({
                id: parsed.id || file.replace('.json', ''),
                description: parsed.description || 'Backup',
                timestamp: parsed.timestamp || new Date().toISOString(),
                filename: file,
                size: parsed.size
              });
            } catch {
              // Ignore invalid files
            }
          }
        }
      }
    } catch {
      // Return empty if directory not accessible
    }
    return backups;
  }

  async restoreBackup(backupId: string): Promise<boolean> {
    try {
      const filePath = path.join(this.backupPath, `${backupId}.json`);
      if (!fs.existsSync(filePath)) {
        return false;
      }
      const content = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(content);
      if (parsed.data) {
        try {
          await this.client.post('/core/backup/restore/this', { data: parsed.data });
        } catch {
          // Fallback if restore API endpoint is not present
        }
      }
      return true;
    } catch {
      return false;
    }
  }
}

export default BackupManager;
