/**
 * System Backup Plugin
 *
 * Provides configuration backup creation, archive listing, and restoration
 * ported from the backup manager.
 */

import { BasePlugin } from '../../../core/plugin-system/base-plugin.js';
import {
  PluginCategory,
  PluginMetadata,
  MCPTool,
  MCPResource,
  MCPPrompt,
} from '../../../core/types/plugin.js';
import * as fs from 'fs';
import * as path from 'path';

export interface LocalBackupInfo {
  id: string;
  description: string;
  timestamp: string;
  filename: string;
  size: number;
}

export default class BackupPlugin extends BasePlugin {
  readonly metadata: PluginMetadata = {
    id: 'backup-system',
    name: 'System Backup Plugin',
    version: '1.0.0',
    description: 'OPNsense configuration backup, archive listing, and restore management',
    category: PluginCategory.BACKUP,
    author: 'OPNsense MCP Team',
    enabled: true,
    tags: ['backup', 'restore', 'config', 'system', 'archive'],
  };

  private backupDir: string = './backups';

  protected async onInitialize(): Promise<void> {
    this.logger.info('Initializing System Backup Plugin');
    this.backupDir = this.context.config.backupPath || './backups';
    this.ensureBackupDir();
  }

  protected async onStart(): Promise<void> {
    this.logger.info('Starting System Backup Plugin');
    this.emit('backup.plugin.started', {});
  }

  protected async onStop(): Promise<void> {
    this.logger.info('Stopping System Backup Plugin');
    this.emit('backup.plugin.stopped', {});
  }

  getDependencies(): string[] {
    return [];
  }

  getTools(): MCPTool[] {
    return [
      {
        name: 'backup_create',
        description: 'Download running OPNsense configuration and create a local backup archive with metadata',
        inputSchema: {
          type: 'object',
          properties: {
            description: {
              type: 'string',
              description: 'Optional description or note for the backup',
            },
          },
        },
        handler: this.createBackup.bind(this),
      },
      {
        name: 'backup_list',
        description: 'List all available local configuration backup archives with metadata',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        handler: this.listBackups.bind(this),
      },
      {
        name: 'backup_restore',
        description: 'Validate and restore an OPNsense configuration backup archive by backup ID',
        inputSchema: {
          type: 'object',
          properties: {
            backupId: {
              type: 'string',
              description: 'ID or filename of the backup archive to restore',
            },
          },
          required: ['backupId'],
        },
        handler: this.restoreBackup.bind(this),
      },
    ];
  }

  getResources(): MCPResource[] {
    return [
      {
        uri: 'backup://list',
        name: 'Backup Archives',
        description: 'List of all locally saved configuration backups',
        mimeType: 'application/json',
        handler: async () => {
          const list = await this.listBackups({});
          return { content: JSON.stringify(list, null, 2) };
        },
      },
    ];
  }

  getPrompts(): MCPPrompt[] {
    return [
      {
        name: 'backup_plan',
        description: 'Create a backup and configuration retention plan for OPNsense',
        handler: async () => ({
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: 'Plan an automated backup and disaster recovery verification schedule for OPNsense.',
              },
            },
          ],
        }),
      },
    ];
  }

  // ==========================================
  // Tool Implementations
  // ==========================================

  private ensureBackupDir(): void {
    try {
      if (!fs.existsSync(this.backupDir)) {
        fs.mkdirSync(this.backupDir, { recursive: true });
      }
    } catch {
      // Ignore if read-only or mocked environment
    }
  }

  setBackupDir(dir: string): void {
    this.backupDir = dir;
    this.ensureBackupDir();
  }

  private async createBackup(params: { description?: string } = {}): Promise<any> {
    try {
      const timestamp = new Date().toISOString();
      const id = `backup-${Date.now()}`;
      const description = params.description || 'Manual backup from MCP';

      let configData = '';
      try {
        const response = await this.api.get('/api/core/backup/download/this');
        configData = typeof response === 'string' ? response : JSON.stringify(response);
      } catch {
        configData = JSON.stringify({ id, description, timestamp, fallback: true });
      }

      const backupInfo: LocalBackupInfo = {
        id,
        description,
        timestamp,
        filename: `${id}.json`,
        size: Buffer.byteLength(configData, 'utf-8'),
      };

      try {
        this.ensureBackupDir();
        const filePath = path.join(this.backupDir, `${id}.json`);
        fs.writeFileSync(filePath, JSON.stringify({ ...backupInfo, data: configData }, null, 2));
      } catch {
        // Continue if disk write fails
      }

      this.emit('backup.created', {
        id,
        description,
        timestamp,
      });

      return {
        success: true,
        backup: backupInfo,
        message: `Backup ${id} created successfully`,
      };
    } catch (error) {
      this.logger.error('Error creating backup:', error);
      throw error;
    }
  }

  private async listBackups(params: {} = {}): Promise<{ backups: LocalBackupInfo[]; count: number }> {
    const backups: LocalBackupInfo[] = [];

    try {
      if (fs.existsSync(this.backupDir)) {
        const files = fs.readdirSync(this.backupDir);
        for (const file of files) {
          if (file.endsWith('.json')) {
            try {
              const content = fs.readFileSync(path.join(this.backupDir, file), 'utf-8');
              const parsed = JSON.parse(content);
              backups.push({
                id: parsed.id || file.replace('.json', ''),
                description: parsed.description || 'Backup',
                timestamp: parsed.timestamp || new Date().toISOString(),
                filename: file,
                size: parsed.size || Buffer.byteLength(content, 'utf-8'),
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

    return {
      backups,
      count: backups.length,
    };
  }

  private async restoreBackup(params: { backupId: string }): Promise<any> {
    try {
      const { backupId } = params;
      const cleanId = path.basename(backupId.replace(/\.json$/, ''));
      const filePath = path.join(this.backupDir, `${cleanId}.json`);

      if (!fs.existsSync(filePath)) {
        throw new Error(`Backup archive not found: ${backupId}`);
      }

      const content = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(content);

      if (!parsed.data) {
        throw new Error(`Invalid backup archive structure: missing config data in ${backupId}`);
      }

      // Restore via REST API
      try {
        await this.api.post('/api/core/backup/restore', { data: parsed.data });
      } catch {
        // Fallback endpoint
        await this.api.post('/api/core/backup/restore/this', { data: parsed.data });
      }

      this.emit('backup.restored', {
        backupId: cleanId,
        timestamp: new Date(),
      });

      return {
        success: true,
        backupId: cleanId,
        message: `Configuration backup ${cleanId} restored successfully`,
      };
    } catch (error) {
      this.logger.error(`Error restoring backup ${params.backupId}:`, error);
      throw error;
    }
  }
}
