import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import BackupPlugin from '../../src/plugins/backup/backup-system/index.js';
import { MockAPIClient } from '../mocks/mock-api-client.js';
import { EventBus } from '../../src/core/event-bus/bus.js';
import { MCPCacheManager } from '../../src/cache/manager.js';
import { ResourceStateStore } from '../../src/state/store.js';
import { Logger, LogLevel } from '../../src/utils/logger.js';
import type { PluginContext } from '../../src/core/types/plugin.js';
import * as fs from 'fs';
import * as path from 'path';

describe('System Backup Plugin', () => {
  let plugin: BackupPlugin;
  let mockApi: MockAPIClient;
  let eventBus: EventBus;
  let context: PluginContext;
  const testBackupDir = path.join(process.cwd(), '.test-backups');

  beforeEach(async () => {
    mockApi = new MockAPIClient();
    eventBus = new EventBus();
    const logger = new Logger({ level: LogLevel.ERROR, output: 'stderr' });

    if (fs.existsSync(testBackupDir)) {
      fs.rmSync(testBackupDir, { recursive: true, force: true });
    }
    fs.mkdirSync(testBackupDir, { recursive: true });

    context = {
      apiClient: mockApi,
      sshExecutor: {} as any,
      eventBus,
      cache: new MCPCacheManager(mockApi),
      state: new ResourceStateStore(),
      logger,
      config: {
        backupPath: testBackupDir,
      },
      getPlugin: () => undefined,
    };

    plugin = new BackupPlugin();
    await plugin.initialize(context);
    plugin.setBackupDir(testBackupDir);
    await plugin.start();
  });

  afterEach(() => {
    if (fs.existsSync(testBackupDir)) {
      fs.rmSync(testBackupDir, { recursive: true, force: true });
    }
  });

  describe('Backup Lifecycle', () => {
    it('creates a configuration backup, lists it, and verifies metadata', async () => {
      mockApi.mockGet('/api/core/backup/download/this', {
        opnsense: {
          version: '24.7',
          interfaces: { wan: { enable: '1' } },
        },
      });

      let backupCreatedEvent: any = null;
      plugin.on('backup.created', (data) => {
        backupCreatedEvent = data.data || data;
      });

      const createTool = plugin.getTools().find(t => t.name === 'backup_create');
      const listTool = plugin.getTools().find(t => t.name === 'backup_list');

      const createRes = await createTool!.handler({
        description: 'Pre-upgrade snapshot',
      });

      expect(createRes.success).toBe(true);
      expect(createRes.backup.id).toMatch(/^backup-\d+$/);
      expect(createRes.backup.description).toBe('Pre-upgrade snapshot');
      expect(createRes.backup.size).toBeGreaterThan(0);
      expect(backupCreatedEvent).not.toBeNull();

      const listRes = await listTool!.handler({});
      expect(listRes.count).toBe(1);
      expect(listRes.backups[0].id).toBe(createRes.backup.id);
      expect(listRes.backups[0].description).toBe('Pre-upgrade snapshot');
    });

    it('restores a configuration backup successfully', async () => {
      let restorePayload: any = null;
      mockApi.mockPost('/api/core/backup/restore', (data) => {
        restorePayload = data;
        return { status: 'ok' };
      });

      let backupRestoredEvent: any = null;
      plugin.on('backup.restored', (data) => {
        backupRestoredEvent = data.data || data;
      });

      // Write mock backup file directly into testBackupDir
      const backupId = 'backup-test-123';
      const backupFile = path.join(testBackupDir, `${backupId}.json`);
      fs.writeFileSync(
        backupFile,
        JSON.stringify({
          id: backupId,
          description: 'Restoration test',
          timestamp: new Date().toISOString(),
          data: '<opnsense><system><hostname>router</hostname></system></opnsense>',
        })
      );

      const restoreTool = plugin.getTools().find(t => t.name === 'backup_restore');
      const restoreRes = await restoreTool!.handler({ backupId });

      expect(restoreRes.success).toBe(true);
      expect(restoreRes.backupId).toBe(backupId);
      expect(backupRestoredEvent).not.toBeNull();
      expect(restorePayload.data).toContain('<opnsense>');
    });

    it('throws error when restoring non-existent backup ID', async () => {
      const restoreTool = plugin.getTools().find(t => t.name === 'backup_restore');
      await expect(
        restoreTool!.handler({ backupId: 'non-existent-backup-id' })
      ).rejects.toThrow('Backup archive not found');
    });
  });
});
