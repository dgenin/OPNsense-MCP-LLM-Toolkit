import { useState, useCallback } from 'react';
import type { SSEEvent } from './useSSE';

const STORAGE_KEY = 'opnsense-mcp-silence-monitoring-system';

/**
 * Returns true if the event originated from the monitoring-system plugin.
 */
export function isMonitoringSystemEvent(event: Pick<SSEEvent, 'pluginId' | 'source'>): boolean {
  return event.pluginId === 'monitoring-system' || event.source === 'monitoring-system';
}

/**
 * Persists and toggles whether noisy monitoring-system events are silenced in the dashboard.
 */
export function useSilenceMonitoring() {
  const [silenceMonitoring, setSilenceMonitoring] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const toggleSilenceMonitoring = useCallback(() => {
    setSilenceMonitoring(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors (e.g., private browsing)
      }
      return next;
    });
  }, []);

  return { silenceMonitoring, toggleSilenceMonitoring };
}
